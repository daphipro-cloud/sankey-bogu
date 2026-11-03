import { HomeAssistant } from 'custom-card-helpers';
import { SankeyBoGuChart, SankeyBoGuRangePicker } from '../src/sankey-bogu-chart';
import { fetchRangeEnergy, presetRange, tariffIntervals, localInput } from '../src/bogu-range';
import { Chart } from '../src/chart';

jest.mock('../src/bogu-range', () => ({
  ...jest.requireActual('../src/bogu-range'),
  fetchRangeEnergy: jest.fn(),
}));

const fetchMock = jest.mocked(fetchRangeEnergy);
const result = {
  values: { 'sensor.source': 6, 'sensor.device': 2 },
  range: { start: Date.now() - 3600000, end: Date.now() - 300000 },
  intervals: [{ start: Date.now() - 3600000, end: Date.now() - 300000 }],
  resolution: '5minute' as const,
  warnings: ['Interpolation 5 minutes'],
};
const config = {
  type: 'custom:ha-sankey-chart-bogu',
  nodes: [{ id: 'sensor.source', type: 'entity' as const, section: 0 },
    { id: 'sensor.device', type: 'entity' as const, section: 1 }],
  links: [{ source: 'sensor.source', target: 'sensor.device' }],
};

describe('BoGu card', () => {
  let card: SankeyBoGuChart;
  let picker: SankeyBoGuRangePicker | undefined;
  beforeAll(() => {
    global.ResizeObserver = class {
      observe(): void { /* jsdom has no layout */ }
      unobserve(): void { /* jsdom has no layout */ }
      disconnect(): void { /* jsdom has no layout */ }
    };
  });
  beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue(result);
    card = new SankeyBoGuChart();
    const states = Object.fromEntries(['sensor.source', 'sensor.device'].map(id => [id, {
      entity_id: id, state: '99999', attributes: { unit_of_measurement: 'kWh', state_class: 'total_increasing' },
      last_changed: '', last_updated: '', context: { id: '', user_id: null, parent_id: null },
    }]));
    card.hass = { states } as HomeAssistant;
    card.setConfig(config);
  });
  afterEach(() => {
    card.remove();
    picker?.remove();
    picker = undefined;
    jest.useRealTimers();
  });
  async function settle(): Promise<void> {
    await card.updateComplete;
    await Promise.resolve();
    await card.updateComplete;
  }
  test('passes only historical range values to an isolated renderer', async () => {
    document.body.appendChild(card);
    await settle();
    const renderer = card.shadowRoot?.querySelector('ha-sankey-chart-bogu-base') as Chart;
    expect(renderer).not.toBeNull();
    expect(renderer.states['sensor.source'].state).toBe('6');
    expect(renderer.states['sensor.device'].state).toBe('2');
    await renderer.updateComplete;
    expect(renderer.shadowRoot?.querySelector('svg')).not.toBeNull();
    expect(card.shadowRoot?.textContent).toContain('Interpolation');
    expect(customElements.get('ha-sankey-chart-bogu')).toBe(SankeyBoGuChart);
    expect(customElements.get('sankey-bogu-chart')).toBeDefined();
  });
  test('never renders a success-shaped live fallback on recorder failure', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    fetchMock.mockRejectedValue(new Error('Historique absent'));
    document.body.appendChild(card);
    await settle();
    expect(card.shadowRoot?.querySelector('ha-sankey-chart-bogu-base')).toBeNull();
    expect(card.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain('Historique absent');
    jest.restoreAllMocks();
  });
  test('clears stale graph when the requested range changes', async () => {
    document.body.appendChild(card);
    await settle();
    fetchMock.mockReset().mockImplementation(() => new Promise(() => undefined));
    window.dispatchEvent(new CustomEvent('sankey-bogu-range-change', {
      detail: {
        start: new Date('2026-10-30T08:15').getTime(),
        end: new Date('2026-11-01T17:45').getTime(),
      },
    }));
    await settle();
    expect(card.shadowRoot?.querySelector('ha-sankey-chart-bogu-base')).toBeNull();
  });
  test('separate range-picker card applies a multi-day date and time range to the chart', async () => {
    document.body.appendChild(card);
    await settle();
    fetchMock.mockClear();

    picker = new SankeyBoGuRangePicker();
    picker.hass = card.hass;
    picker.setConfig({});
    document.body.appendChild(picker);
    await picker.updateComplete;

    const startDate = picker.shadowRoot?.querySelector('input[name="start-date"]') as HTMLInputElement;
    const endDate = picker.shadowRoot?.querySelector('input[name="end-date"]') as HTMLInputElement;
    const changes: Array<[HTMLInputElement, string]> = [
      [startDate, '2026-10-30'],
      [endDate, '2026-11-01'],
    ];
    changes.forEach(([input, value]) => {
      input.value = value;
      input.dispatchEvent(new Event('change'));
    });
    await picker.updateComplete;

    async function setTime(target: 'start' | 'end', hour: number, minute: number): Promise<void> {
      const label = target === 'start' ? 'Heure de début' : 'Heure de fin';
      picker!.shadowRoot!.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!.click();
      await picker!.updateComplete;
      const hourWheel = picker!.shadowRoot!.querySelector<HTMLElement>('.wheel-hour')!;
      const minuteWheel = picker!.shadowRoot!.querySelector<HTMLElement>('.wheel-minute')!;
      hourWheel.scrollTop = hour * 44;
      minuteWheel.scrollTop = minute * 44;
      hourWheel.dispatchEvent(new Event('scroll'));
      minuteWheel.dispatchEvent(new Event('scroll'));
      await new Promise(resolve => setTimeout(resolve, 150));
      await picker!.updateComplete;
      picker!.shadowRoot!.querySelector<HTMLButtonElement>('.confirm-time')!.click();
      await picker!.updateComplete;
    }

    expect(picker.shadowRoot?.querySelectorAll('input[type="time"]')).toHaveLength(0);
    await setTime('start', 8, 15);
    await setTime('end', 17, 45);
    expect(picker.shadowRoot?.querySelector('.apply-range')).toBeNull();
    expect(card.shadowRoot?.querySelector('button')).toBeNull();
    await settle();
    expect(fetchMock).toHaveBeenLastCalledWith(expect.anything(), {
      start: new Date('2026-10-30T08:15').getTime(),
      end: new Date('2026-11-01T17:45').getTime(),
    }, expect.anything(), 'all', expect.anything());
  });
  test('compact date rows retain explicit accessible names and all controls', async () => {
    picker = new SankeyBoGuRangePicker();
    picker.setConfig({});
    document.body.appendChild(picker);
    await picker.updateComplete;

    const groups = [...picker.shadowRoot!.querySelectorAll('.period-group')];
    expect(groups).toHaveLength(2);
    expect(groups.map(group => group.querySelector('.period-label')?.textContent)).toEqual(['Du', 'Au']);
    expect(groups.map(group => group.querySelector('input')?.getAttribute('aria-label')))
      .toEqual(['Date de début', 'Date de fin']);
    expect(groups.map(group => group.querySelector('.time-field')?.getAttribute('aria-label')))
      .toEqual([expect.stringMatching(/^Heure de début : /), expect.stringMatching(/^Heure de fin : /)]);
    expect(picker.shadowRoot!.querySelectorAll('.presets button')).toHaveLength(4);
    expect(picker.shadowRoot!.querySelectorAll('.tariffs button')).toHaveLength(3);
  });
  test('quick period selectors use a pill state and clear it for a custom range', async () => {
    const now = new Date(2026, 10, 3, 12, 34, 56);
    jest.useFakeTimers({ now, doNotFake: ['setTimeout', 'clearTimeout'] });
    picker = new SankeyBoGuRangePicker();
    document.body.appendChild(picker);
    picker.setConfig({});
    await picker.updateComplete;

    const presets = [...picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.presets .preset')];
    expect(presets.map(button => button.textContent?.trim())).toEqual([
      '22 h–6 h', 'Cycle depuis 6 h', 'Aujourd’hui', 'Hier',
    ]);
    expect(presets.map(button => button.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true', 'false']);
    const expected = presetRange('today', now);
    expect(picker.shadowRoot!.querySelector<HTMLInputElement>('input[name="start-date"]')!.value)
      .toBe(localInput(new Date(expected.start)).split('T')[0]);
    expect(picker.shadowRoot!.querySelector<HTMLButtonElement>('button[aria-label^="Heure de fin"]')!.textContent)
      .toContain(localInput(new Date(expected.end)).split('T')[1]);

    presets[2].click();
    await picker.updateComplete;
    expect(presets[2].getAttribute('aria-pressed')).toBe('true');
    expect(presets.filter((_, index) => index !== 2)
      .every(button => button.getAttribute('aria-pressed') === 'false')).toBe(true);

    const startDate = picker.shadowRoot?.querySelector('input[name="start-date"]') as HTMLInputElement;
    startDate.value = '2026-10-30';
    startDate.dispatchEvent(new Event('change'));
    await picker.updateComplete;
    expect(presets.every(button => button.getAttribute('aria-pressed') === 'false')).toBe(true);
  });
  test('chart defaults to today ending ten minutes before now', async () => {
    const now = new Date(2026, 10, 3, 12, 34, 56);
    jest.useFakeTimers({ now, doNotFake: ['setTimeout', 'clearTimeout'] });
    card.setConfig(config);
    document.body.appendChild(card);
    await settle();

    const expected = presetRange('today', now);
    const [startDate, startTime] = localInput(new Date(expected.start)).split('T');
    const [endDate, endTime] = localInput(new Date(expected.end)).split('T');
    expect(fetchMock).toHaveBeenLastCalledWith(expect.anything(), {
      start: new Date(`${startDate}T${startTime}`).getTime(),
      end: new Date(`${endDate}T${endTime}`).getTime(),
    }, expect.anything(), 'all', expect.anything());
  });
  test('Tout recalculates immediately and retains the selected preset without history', async () => {
    document.body.appendChild(card);
    await settle();
    picker = new SankeyBoGuRangePicker();
    picker.setConfig({});
    document.body.appendChild(picker);
    await picker.updateComplete;
    const today = picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.presets button')[2];
    today.click();
    await settle();
    const range = fetchMock.mock.calls[fetchMock.mock.calls.length - 1][1];
    const tariffs = [...picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tariffs button')];
    expect(tariffs.map(button => button.textContent?.trim())).toEqual(['Tout', 'HC', 'HP']);
    fetchMock.mockClear();
    tariffs[0].click();
    await picker.updateComplete;
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(expect.anything(), range, expect.anything(), 'all', expect.anything());
    expect(tariffs[0].getAttribute('aria-pressed')).toBe('true');
    expect(today.getAttribute('aria-pressed')).toBe('true');
  });
  test('tariff buttons fill actual Winky boundaries across multiple days and Tout restores the search', async () => {
    const timestamp = (time: string): number => new Date(time).getTime();
    const historyMock = jest.fn().mockResolvedValue({
      'sensor.custom_tariff': [
        { s: 'HC BLEU', lu: timestamp('2026-10-29T00:00') / 1000 },
        { s: 'HP BLEU', lu: timestamp('2026-10-29T07:35:12') / 1000 },
        { s: 'HC BLEU', lu: timestamp('2026-10-29T21:10:20') / 1000 },
        { s: 'HP BLANC', lu: timestamp('2026-10-30T07:05') / 1000 },
        { s: 'HC BLANC', lu: timestamp('2026-10-30T20:45') / 1000 },
      ],
    });
    document.body.appendChild(card);
    await settle();
    picker = new SankeyBoGuRangePicker();
    picker.hass = { ...card.hass, callWS: historyMock };
    picker.setConfig({
      range_start: '2026-10-29T00:00', range_end: '2026-10-31T00:00', tariff_entity: 'sensor.custom_tariff',
    });
    document.body.appendChild(picker);
    await picker.updateComplete;
    const tariffs = [...picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tariffs button')];

    for (const [index, from, to, filter] of [
      [2, '2026-10-29T07:35', '2026-10-30T20:45', 'hp'],
      [1, '2026-10-29T00:00', '2026-10-31T00:00', 'hc'],
      [0, '2026-10-29T00:00', '2026-10-31T00:00', 'all'],
    ] as const) {
      fetchMock.mockClear();
      tariffs[index].click();
      await Promise.resolve();
      await picker.updateComplete;
      await settle();
      expect(picker.shadowRoot!.querySelector<HTMLInputElement>('input[name="start-date"]')!.value).toBe(from.split('T')[0]);
      expect(picker.shadowRoot!.querySelector<HTMLInputElement>('input[name="end-date"]')!.value).toBe(to.split('T')[0]);
      expect([...picker.shadowRoot!.querySelectorAll('.time-field span')].map(span => span.textContent))
        .toEqual([from.split('T')[1], to.split('T')[1]]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenLastCalledWith(expect.anything(), {
        start: timestamp(from), end: timestamp(to),
      }, expect.anything(), filter, expect.anything());
      expect(tariffs[index].getAttribute('aria-pressed')).toBe('true');
    }
    expect(historyMock).toHaveBeenCalledTimes(2);
    expect(historyMock).toHaveBeenLastCalledWith(expect.objectContaining({
      entity_ids: ['sensor.custom_tariff'],
      start_time: new Date('2026-10-29T00:00').toISOString(),
      end_time: new Date('2026-10-31T00:00').toISOString(),
    }));
    expect(picker.shadowRoot!.querySelector('.tariff-intervals')).toBeNull();
  });
  test.each(
    (['today', 'yesterday', 'night', 'cycle'] as const).flatMap(preset =>
      (['hc', 'hp'] as const).flatMap(filter =>
        (['preset-first', 'tariff-first'] as const).map(order => ({ preset, filter, order })))),
  )('$preset + $filter ($order) uses Winky inside the shortcut, including empty matches', async ({ preset, filter, order }) => {
    jest.useFakeTimers({ now: new Date('2026-11-01T17:15'), doNotFake: ['setTimeout', 'clearTimeout'] });
    const history = ['2026-10-30', '2026-10-31', '2026-11-01'].flatMap(date => [
      { s: 'HC BLEU', lu: new Date(`${date}T00:00`).getTime() / 1000 },
      { s: 'HP BLEU', lu: new Date(`${date}T07:20`).getTime() / 1000 },
      { s: 'HC BLEU', lu: new Date(`${date}T21:40`).getTime() / 1000 },
    ]);
    const historyMock = jest.fn().mockResolvedValue({ 'sensor.winky_periode_tarifaire_2': history });
    picker = new SankeyBoGuRangePicker();
    picker.hass = { ...card.hass, callWS: historyMock };
    picker.setConfig({});
    document.body.appendChild(picker);
    await picker.updateComplete;
    const index = { night: 0, cycle: 1, today: 2, yesterday: 3 }[preset];
    const presetButton = picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.presets button')[index];
    const tariffButton = picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tariffs button')[filter === 'hc' ? 1 : 2];
    const settlePicker = async (): Promise<void> => {
      await new Promise(resolve => setTimeout(resolve, 0));
      await picker!.updateComplete;
    };
    if (order === 'tariff-first') {
      tariffButton.click();
      await settlePicker();
    } else {
      presetButton.click();
      await settlePicker();
    }
    const previous = [...picker.shadowRoot!.querySelectorAll('.time-field span')].map(span => span.textContent);
    const requested = presetRange(preset);
    const intervals = tariffIntervals(history, requested, filter);
    const change = jest.fn();
    window.addEventListener('sankey-bogu-range-change', change);
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      if (order === 'tariff-first') presetButton.click();
      else tariffButton.click();
      await settlePicker();
      expect(historyMock).toHaveBeenLastCalledWith(expect.objectContaining({
        start_time: new Date(requested.start).toISOString(),
        end_time: new Date(requested.end).toISOString(),
      }));
      if (intervals.length) {
        const from = localInput(new Date(Math.floor(intervals[0].start / 60000) * 60000));
        const to = localInput(new Date(Math.min(requested.end,
          Math.ceil(intervals[intervals.length - 1].end / 60000) * 60000)));
        expect([...picker.shadowRoot!.querySelectorAll('input[type="date"]')]
          .map(input => (input as HTMLInputElement).value)).toEqual([from.split('T')[0], to.split('T')[0]]);
        expect([...picker.shadowRoot!.querySelectorAll('.time-field span')].map(span => span.textContent))
          .toEqual([from.split('T')[1], to.split('T')[1]]);
        expect(tariffButton.getAttribute('aria-pressed')).toBe('true');
        expect(presetButton.getAttribute('aria-pressed')).toBe('true');
        expect(picker.shadowRoot!.querySelectorAll('.tariff-intervals li')).toHaveLength(intervals.length);
        expect(change).toHaveBeenCalledTimes(1);
        expect(change.mock.calls[0][0].detail.tariff_filter).toBe(filter);
        picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tariffs button')[0].click();
        await settlePicker();
        expect([...picker.shadowRoot!.querySelectorAll('.time-field span')].map(span => span.textContent))
          .toEqual([localInput(new Date(requested.start)).split('T')[1], localInput(new Date(requested.end)).split('T')[1]]);
        expect(picker.shadowRoot!.querySelector('.tariff-intervals')).toBeNull();
      } else {
        expect(picker.shadowRoot!.querySelector('[role="alert"]')!.textContent).toContain(`Aucune plage ${filter.toUpperCase()}`);
        expect(change).not.toHaveBeenCalled();
        expect([...picker.shadowRoot!.querySelectorAll('.time-field span')].map(span => span.textContent)).toEqual(previous);
      }
    } finally {
      window.removeEventListener('sankey-bogu-range-change', change);
      consoleError.mockRestore();
    }
  });
  test('HC split across midnight bounds can retain 00:00 while exposing both actual intervals', async () => {
    picker = new SankeyBoGuRangePicker();
    picker.hass = { ...card.hass, callWS: jest.fn().mockResolvedValue({
      'sensor.winky_periode_tarifaire_2': [
        { s: 'HC BLEU', lu: new Date('2026-10-29T00:00').getTime() / 1000 },
        { s: 'HP BLEU', lu: new Date('2026-10-29T07:20').getTime() / 1000 },
        { s: 'HC BLEU', lu: new Date('2026-10-29T21:40').getTime() / 1000 },
      ],
    }) };
    picker.setConfig({ range_start: '2026-10-29T00:00', range_end: '2026-10-30T00:00' });
    document.body.appendChild(picker);
    await picker.updateComplete;
    picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tariffs button')[1].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await picker.updateComplete;
    expect([...picker.shadowRoot!.querySelectorAll('.time-field span')].map(span => span.textContent))
      .toEqual(['00:00', '00:00']);
    expect(picker.shadowRoot!.querySelector('.tariffs button[aria-pressed="true"]')!.textContent).toBe('HC');
    expect(picker.shadowRoot!.querySelector('.tariff-intervals summary')!.textContent).toContain('2 plage(s) HC');
    const rows = [...picker.shadowRoot!.querySelectorAll('.tariff-intervals li')];
    expect(rows[0].textContent).toContain(new Date('2026-10-29T07:20').toLocaleString());
    expect(rows[1].textContent).toContain(new Date('2026-10-29T21:40').toLocaleString());
  });
  test.each(['preset', 'tariff'])('a rapid %s click wins even when the previous HP reply arrives last', async action => {
    jest.useFakeTimers({ now: new Date('2026-11-01T17:15'), doNotFake: ['setTimeout', 'clearTimeout'] });
    const history = ['2026-10-30', '2026-10-31', '2026-11-01'].flatMap(date => [
      { s: 'HC BLEU', lu: new Date(`${date}T00:00`).getTime() / 1000 },
      { s: 'HP BLEU', lu: new Date(`${date}T07:20`).getTime() / 1000 },
      { s: 'HC BLEU', lu: new Date(`${date}T21:40`).getTime() / 1000 },
    ]);
    const resolvers: ((response: Record<string, typeof history>) => void)[] = [];
    const historyMock = jest.fn().mockImplementation(() => new Promise(resolve => { resolvers.push(resolve); }));
    picker = new SankeyBoGuRangePicker();
    picker.hass = { ...card.hass, callWS: historyMock };
    picker.setConfig({});
    document.body.appendChild(picker);
    await picker.updateComplete;
    const tariffs = picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tariffs button');
    tariffs[2].click();
    await picker.updateComplete;
    if (action === 'preset') picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.presets button')[1].click();
    else tariffs[1].click();
    await picker.updateComplete;
    expect(resolvers).toHaveLength(2);
    resolvers[1]({ 'sensor.winky_periode_tarifaire_2': history });
    await new Promise(resolve => setTimeout(resolve, 0));
    await picker.updateComplete;
    const fields = [...picker.shadowRoot!.querySelectorAll('.time-field span')].map(span => span.textContent);
    const intervals = picker.shadowRoot!.querySelector('.tariff-intervals')!.textContent;
    expect(tariffs[action === 'preset' ? 2 : 1].getAttribute('aria-pressed')).toBe('true');
    if (action === 'preset') {
      expect(fields).toEqual(['07:20', '17:15']);
      expect(picker.shadowRoot!.querySelectorAll('.presets button')[1].getAttribute('aria-pressed')).toBe('true');
    }
    resolvers[0]({ 'sensor.winky_periode_tarifaire_2': history });
    await new Promise(resolve => setTimeout(resolve, 0));
    await picker.updateComplete;
    expect([...picker.shadowRoot!.querySelectorAll('.time-field span')].map(span => span.textContent)).toEqual(fields);
    expect(picker.shadowRoot!.querySelector('.tariff-intervals')!.textContent).toBe(intervals);
    expect(tariffs[action === 'preset' ? 2 : 1].getAttribute('aria-pressed')).toBe('true');
    expect(picker.shadowRoot!.querySelector('[role="status"]')).toBeNull();
  });
  test('tariff filter rejects an empty start date without fetching', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    document.body.appendChild(card);
    await settle();
    picker = new SankeyBoGuRangePicker();
    picker.setConfig({});
    document.body.appendChild(picker);
    await picker.updateComplete;
    const date = picker.shadowRoot!.querySelector<HTMLInputElement>('input[name="start-date"]')!;
    date.value = '';
    date.dispatchEvent(new Event('change'));
    await picker.updateComplete;
    fetchMock.mockClear();

    picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tariffs button')[1].click();
    await picker.updateComplete;
    expect(fetchMock).not.toHaveBeenCalled();
    expect(picker.shadowRoot!.querySelector('[role="alert"]')!.textContent).toContain('antérieure');
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
  test('HC fills an overnight interval from history rather than a fixed 22h-6h schedule', async () => {
    picker = new SankeyBoGuRangePicker();
    picker.hass = { ...card.hass, callWS: jest.fn().mockResolvedValue({
      'sensor.winky_periode_tarifaire_2': [
        { s: 'HP BLEU', lu: new Date('2026-10-29T00:00').getTime() / 1000 },
        { s: 'HC BLEU', lu: new Date('2026-10-29T23:10').getTime() / 1000 },
        { s: 'HP BLANC', lu: new Date('2026-10-30T05:25:20').getTime() / 1000 },
      ],
    }) };
    picker.setConfig({ range_start: '2026-10-29T00:00', range_end: '2026-10-30T12:00' });
    document.body.appendChild(picker);
    await picker.updateComplete;
    picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tariffs button')[1].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await picker.updateComplete;
    expect([...picker.shadowRoot!.querySelectorAll('input[type="date"]')]
      .map(input => (input as HTMLInputElement).value)).toEqual(['2026-10-29', '2026-10-30']);
    expect([...picker.shadowRoot!.querySelectorAll('.time-field span')].map(span => span.textContent))
      .toEqual(['23:10', '05:26']);
    expect(picker.shadowRoot!.querySelector('.tariffs button[aria-pressed="true"]')!.textContent).toBe('HC');
  });
  test('Today then HC selects the confirmed morning despite Winky outages later that day', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-01T18:00'), doNotFake: ['setTimeout', 'clearTimeout'] });
    document.body.appendChild(card);
    await settle();
    picker = new SankeyBoGuRangePicker();
    picker.hass = { ...card.hass, callWS: jest.fn().mockResolvedValue({
      'sensor.winky_periode_tarifaire_2': [
        { s: 'HC BLEU', lu: new Date('2026-10-31T22:00:25').getTime() / 1000 },
        { s: 'HP BLEU', lu: new Date('2026-11-01T06:00:12').getTime() / 1000 },
        { s: 'unavailable', lu: new Date('2026-11-01T09:18:06').getTime() / 1000 },
        { s: 'unknown', lu: new Date('2026-11-01T09:18:06.105').getTime() / 1000 },
        { s: 'HP BLEU', lu: new Date('2026-11-01T09:18:06.967').getTime() / 1000 },
      ],
    }) };
    picker.setConfig({});
    document.body.appendChild(picker);
    await picker.updateComplete;
    picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.presets button')[2].click();
    await picker.updateComplete;
    fetchMock.mockClear();
    picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tariffs button')[1].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await picker.updateComplete;
    await settle();
    expect([...picker.shadowRoot!.querySelectorAll('.time-field span')].map(span => span.textContent))
      .toEqual(['00:00', '06:01']);
    expect(picker.shadowRoot!.querySelector('[role="alert"]')).toBeNull();
    expect(picker.shadowRoot!.querySelector('.tariff-warning')!.textContent).toContain('incomplet');
    expect(picker.shadowRoot!.querySelectorAll('.tariff-intervals li')).toHaveLength(1);
    expect(fetchMock).toHaveBeenLastCalledWith(expect.anything(), {
      start: new Date('2026-11-01T00:00').getTime(), end: new Date('2026-11-01T06:01').getTime(),
    }, expect.anything(), 'hc', expect.anything());
  });
  test.each(['empty', 'unknown', 'failure'])('tariff lookup reports %s history without changing inputs', async mode => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const historyMock = jest.fn();
    if (mode === 'failure') historyMock.mockRejectedValue(new Error('Historique inaccessible'));
    else historyMock.mockResolvedValue({
      'sensor.winky_periode_tarifaire_2': [{
        s: mode === 'empty' ? 'HC BLEU' : 'unknown', lu: new Date('2026-10-29T00:00').getTime() / 1000,
      }],
    });
    picker = new SankeyBoGuRangePicker();
    picker.hass = { ...card.hass, callWS: historyMock };
    picker.setConfig({ range_start: '2026-10-29T08:15', range_end: '2026-10-30T17:45' });
    document.body.appendChild(picker);
    await picker.updateComplete;
    picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tariffs button')[2].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await picker.updateComplete;
    expect(picker.shadowRoot!.querySelector('[role="alert"]')).not.toBeNull();
    expect(picker.shadowRoot!.querySelector('.tariffs button[aria-pressed="true"]')!.textContent).toBe('Tout');
    expect([...picker.shadowRoot!.querySelectorAll('.time-field span')].map(span => span.textContent))
      .toEqual(['08:15', '17:45']);
    expect(picker.shadowRoot!.querySelector('[role="status"]')).toBeNull();
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
  test.each(['date', 'all', 'disconnect'])('pending tariff history cannot overwrite a newer %s selection', async action => {
    let resolveHistory!: (history: Record<string, { s: string; lu: number }[]>) => void;
    const historyMock = jest.fn().mockImplementation(() => new Promise(resolve => { resolveHistory = resolve; }));
    picker = new SankeyBoGuRangePicker();
    picker.hass = { ...card.hass, callWS: historyMock };
    picker.setConfig({ range_start: '2026-10-29T00:00', range_end: '2026-10-31T00:00' });
    document.body.appendChild(picker);
    await picker.updateComplete;
    picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tariffs button')[2].click();
    await picker.updateComplete;
    expect(picker.shadowRoot!.querySelector('[role="status"]')).not.toBeNull();
    const date = picker.shadowRoot!.querySelector<HTMLInputElement>('input[name="start-date"]')!;
    if (action === 'date') {
      date.value = '2026-10-30';
      date.dispatchEvent(new Event('change'));
    } else if (action === 'all') {
      picker.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tariffs button')[0].click();
    } else picker.remove();
    resolveHistory({ 'sensor.winky_periode_tarifaire_2': [
      { s: 'HP BLEU', lu: new Date('2026-10-29T06:00').getTime() / 1000 },
    ] });
    await Promise.resolve();
    await picker.updateComplete;
    expect(date.value).toBe(action === 'date' ? '2026-10-30' : '2026-10-29');
    expect(picker.shadowRoot!.querySelector('.tariffs button[aria-pressed="true"]')!.textContent).toBe('Tout');
    expect(picker.shadowRoot!.querySelector('[role="status"]')).toBeNull();
  });
  test('date edits recalculate immediately but invalid ranges show an error without fetching', async () => {
    document.body.appendChild(card);
    await settle();
    picker = new SankeyBoGuRangePicker();
    picker.setConfig({ range_start: '2026-10-29T08:00', range_end: '2026-11-01T18:00' });
    document.body.appendChild(picker);
    await picker.updateComplete;
    fetchMock.mockClear();
    const date = picker.shadowRoot!.querySelector<HTMLInputElement>('input[name="start-date"]')!;
    date.value = '2026-10-30';
    date.dispatchEvent(new Event('change'));
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenLastCalledWith(expect.anything(), {
      start: new Date('2026-10-30T08:00').getTime(),
      end: new Date('2026-11-01T18:00').getTime(),
    }, expect.anything(), 'all', expect.anything());
    fetchMock.mockClear();
    date.value = '2026-11-02';
    date.dispatchEvent(new Event('change'));
    await picker.updateComplete;
    expect(fetchMock).not.toHaveBeenCalled();
    expect(picker.shadowRoot!.querySelector('[role="alert"]')?.textContent).toContain('antérieure');
  });
  test('chart reconnects to the current picker range and tariff', async () => {
    picker = new SankeyBoGuRangePicker();
    picker.setConfig({ range_start: '2026-10-30T08:00', range_end: '2026-11-01T18:00', tariff_filter: 'hc' });
    document.body.appendChild(picker);
    await picker.updateComplete;
    document.body.appendChild(card);
    await settle();
    expect(fetchMock).toHaveBeenLastCalledWith(expect.anything(), {
      start: new Date('2026-10-30T08:00').getTime(),
      end: new Date('2026-11-01T18:00').getTime(),
    }, expect.anything(), 'hc', expect.anything());
    card.remove();
    fetchMock.mockClear();
    document.body.appendChild(card);
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][3]).toBe('hc');
  });
  test('clean chart contains no explanatory text or apply buttons but retains warnings', async () => {
    fetchMock.mockResolvedValue({ ...result, warnings: [] });
    document.body.appendChild(card);
    await settle();
    expect(card.shadowRoot!.querySelector('h2, p, button, select, .controls')).toBeNull();
    expect(card.shadowRoot!.querySelector('ha-sankey-chart-bogu-base')).not.toBeNull();
    fetchMock.mockResolvedValue(result);
    window.dispatchEvent(new CustomEvent('sankey-bogu-range-change', { detail: result.range }));
    await settle();
    expect(card.shadowRoot!.querySelector('.warning')?.textContent).toContain('Interpolation');
  });
  test('drops obsolete asynchronous results', async () => {
    let resolveOld: (value: typeof result) => void = () => undefined;
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    document.body.appendChild(card);
    await card.updateComplete;
    card.setConfig({ ...config, tariff_filter: 'hp' });
    await settle();
    resolveOld({ ...result, values: { 'sensor.source': 888, 'sensor.device': 888 } });
    await settle();
    const renderer = card.shadowRoot?.querySelector('ha-sankey-chart-bogu-base') as Chart;
    expect(renderer.states['sensor.source'].state).toBe('6');
  });
  test('does not register the upstream card name', () => {
    expect(customElements.get('sankey-chart')).toBeUndefined();
  });
  test('provides the Sankey editor in BoGu mode without registering the upstream card', async () => {
    const editor = await SankeyBoGuChart.getConfigElement();
    expect(editor.tagName.toLowerCase()).toBe('ha-sankey-chart-bogu-editor');
    expect(editor).toHaveProperty('bogu', true);
    expect(customElements.get('sankey-chart-editor')).toBeDefined();
    expect(customElements.get('ha-sankey-chart-bogu-editor')).toBeDefined();
    expect(customElements.get('sankey-bogu-chart-editor')).toBeDefined();
    expect(customElements.get('sankey-chart')).toBeUndefined();
  });
});
