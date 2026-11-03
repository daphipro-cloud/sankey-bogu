import { HomeAssistant } from 'custom-card-helpers';
import { fetchRangeEnergy, presetRange, sumForIntervals, tariffIntervals, tariffCoverage, validateRange } from '../src/bogu-range';

const minute = 60000;
const origin = new Date('2026-10-30T00:00:00Z').getTime();
const range = { start: origin, end: origin + 10 * minute };
const samples = [
  { start: origin - 5 * minute, end: origin, sum: 100 },
  { start: origin, end: origin + 5 * minute, sum: 102 },
  { start: origin + 5 * minute, end: origin + 10 * minute, sum: 106 },
];

describe('BoGu range calculations', () => {
  test('counts only energy inside arbitrary boundaries', () => {
    expect(sumForIntervals(samples, [{ start: origin + minute, end: origin + 7 * minute }], 5 * minute)).toBeCloseTo(3.2, 8);
  });
  test('sums disjoint intervals without double-counting the gaps', () => {
    expect(sumForIntervals(samples, [
      { start: origin, end: origin + 2 * minute },
      { start: origin + 8 * minute, end: range.end },
    ], 5 * minute)).toBeCloseTo(2.4, 8);
  });
  test('uses recorder sums rather than resettable daily source values', () => {
    expect(sumForIntervals(samples, [range], 5 * minute)).toBe(6);
  });
  test('zero retained tariff intervals is legitimately zero', () => {
    expect(sumForIntervals(samples, [], 5 * minute)).toBe(0);
  });
  test('rejects missing start coverage', () => {
    expect(() => sumForIntervals(samples.slice(1), [range], 5 * minute)).toThrow('limites');
  });
  test('rejects missing end coverage', () => {
    expect(() => sumForIntervals(samples.slice(0, 2), [range], 5 * minute)).toThrow('limites');
  });
  test('rejects gaps rather than interpolating across missing statistics', () => {
    expect(() => sumForIntervals([samples[0], samples[2]], [range], 5 * minute)).toThrow('Trou');
  });
  test.each([null, undefined, NaN, Infinity])('rejects invalid sum %s', sum => {
    expect(() => sumForIntervals([samples[0], { ...samples[1], sum }, samples[2]], [range], 5 * minute)).toThrow('invalides');
  });
  test('rejects decreasing recorder sum', () => {
    expect(() => sumForIntervals([samples[0], { ...samples[1], sum: 99 }, samples[2]], [range], 5 * minute)).toThrow('diminue');
  });
  test.each([
    { start: NaN, end: range.end }, { start: range.end, end: range.start }, { start: origin, end: origin },
  ])('rejects invalid range %s', invalid => {
    expect(() => validateRange(invalid)).toThrow();
  });
  test('rejects future range', () => {
    expect(() => validateRange(range, origin)).toThrow('futur');
  });
  test('all filter does not depend on tariff history', () => {
    expect(tariffIntervals([], range, 'all')).toEqual([range]);
  });
  const history = [
    { s: 'HP BLEU', lu: origin / 1000 },
    { s: 'HC BLEU', lu: (origin + 2 * minute) / 1000 },
    { s: 'HP BLANC', lu: (origin + 4 * minute) / 1000 },
    { s: 'HC BLANC', lu: (origin + 7 * minute) / 1000 },
  ];
  test('finds multiple HC windows including midday windows', () => {
    expect(tariffIntervals(history, range, 'hc')).toEqual([
      { start: origin + 2 * minute, end: origin + 4 * minute },
      { start: origin + 7 * minute, end: range.end },
    ]);
  });
  test('HC plus HP equals all on the same complete range', () => {
    const hc = sumForIntervals(samples, tariffIntervals(history, range, 'hc'), 5 * minute);
    const hp = sumForIntervals(samples, tariffIntervals(history, range, 'hp'), 5 * minute);
    expect(hc + hp).toBeCloseTo(sumForIntervals(samples, [range], 5 * minute), 10);
  });
  test('a tariff change at the end is excluded', () => {
    expect(tariffIntervals([{ s: 'HP BLEU', lu: origin / 1000 }, { s: 'HC BLEU', lu: range.end / 1000 }], range, 'hc')).toEqual([]);
  });
  test('recognizes initial state before the start', () => {
    expect(tariffIntervals([{ s: ' hc rouge ', lu: origin / 1000 - 3600 }], range, 'hc')).toEqual([range]);
  });
  test('rejects missing tariff history', () => {
    expect(() => tariffIntervals([], range, 'hc')).toThrow('Historique');
  });
  test('rejects tariff unknown during a selected period', () => {
    expect(() => tariffIntervals([...history, { s: 'unavailable', lu: (origin + 8 * minute) / 1000 }], range, 'hc')).toThrow('indéterminé');
  });
  test('retains confirmed HC before later Winky outages but strict energy filtering still rejects gaps', () => {
    const interrupted = [
      { s: 'HC BLEU', lu: origin / 1000 - 3600 },
      { s: 'HP BLEU', lu: (origin + 2 * minute) / 1000 },
      { s: 'unavailable', lu: (origin + 4 * minute) / 1000 },
      { s: 'unknown', lu: (origin + 5 * minute) / 1000 },
      { s: 'HP BLEU', lu: (origin + 6 * minute) / 1000 },
    ];
    expect(tariffCoverage(interrupted, range, 'hc')).toEqual({
      intervals: [{ start: origin, end: origin + 2 * minute }],
      unknownIntervals: [
        { start: origin + 4 * minute, end: origin + 5 * minute },
        { start: origin + 5 * minute, end: origin + 6 * minute },
      ],
    });
    expect(() => tariffIntervals(interrupted, range, 'hc')).toThrow('indéterminé');
    expect(tariffIntervals(interrupted, { start: origin, end: origin + 2 * minute }, 'hc'))
      .toEqual([{ start: origin, end: origin + 2 * minute }]);
  });
  test('night preset preserves a complete last night after 06h', () => {
    const now = new Date(2026, 10, 1, 14, 30);
    const preset = presetRange('night', now);
    expect(new Date(preset.start).getHours()).toBe(22);
    expect(new Date(preset.start).getDate()).toBe(31);
    expect(new Date(preset.end).getHours()).toBe(6);
    expect(new Date(preset.end).getDate()).toBe(1);
  });
  test('night preset returns current night before 06h', () => {
    const now = new Date(2026, 10, 1, 3, 30);
    expect(presetRange('night', now).end).toBe(now.getTime());
  });
  test('yesterday uses calendar boundaries, not a fixed duration', () => {
    const preset = presetRange('yesterday', new Date(2026, 9, 26, 12));
    expect(new Date(preset.start).getDate()).toBe(25);
    expect(new Date(preset.end).getDate()).toBe(26);
    expect(new Date(preset.start).getHours()).toBe(0);
  });
  test('today ends ten minutes before now without crossing before midnight', () => {
    const now = new Date(2026, 10, 3, 12, 34, 56);
    const range = presetRange('today', now);
    expect(new Date(range.start).getHours()).toBe(0);
    expect(range.end).toBe(now.getTime() - 10 * minute);

    const early = new Date(2026, 10, 3, 0, 5);
    expect(presetRange('today', early).end).toBe(early.getTime());
  });
});

describe('BoGu recorder requests', () => {
  const states = {
    'sensor.energy': {
      entity_id: 'sensor.energy', state: '9000',
      attributes: { unit_of_measurement: 'kWh', state_class: 'total_increasing' },
      last_changed: '', last_updated: '',
      context: { id: '', user_id: null, parent_id: null },
    },
  };
  test('never uses current cumulative state as selected energy', async () => {
    const callWS = jest.fn().mockResolvedValue({ 'sensor.energy': samples });
    const hass: Pick<HomeAssistant, 'callWS' | 'states'> = { states, callWS };
    const result = await fetchRangeEnergy(hass, range, ['sensor.energy'], 'all', 'sensor.tariff');
    expect(result.values['sensor.energy']).toBe(6);
    expect(callWS).toHaveBeenCalledTimes(1);
    expect(callWS.mock.calls[0][0].units).toEqual({ energy: 'kWh' });
  });
  test('fetches actual historical tariff, not the current tariff', async () => {
    const callWS = jest.fn().mockResolvedValueOnce({ 'sensor.energy': samples })
      .mockResolvedValueOnce({ 'sensor.tariff': [{ s: 'HC BLEU', lu: origin / 1000 }] });
    const result = await fetchRangeEnergy({ states, callWS }, range, ['sensor.energy'], 'hc', 'sensor.tariff');
    expect(result.values['sensor.energy']).toBe(6);
    expect(callWS.mock.calls[1][0].type).toBe('history/history_during_period');
  });
  test('falls back to long-term hourly statistics explicitly', async () => {
    const hourly = [
      { start: origin - 3600000, end: origin, sum: 100 },
      { start: origin, end: origin + 3600000, sum: 106 },
    ];
    const callWS = jest.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({ 'sensor.energy': hourly });
    const result = await fetchRangeEnergy({ states, callWS }, range, ['sensor.energy'], 'all', 'sensor.tariff');
    expect(result.resolution).toBe('hour');
    expect(result.values['sensor.energy']).toBe(1);
    expect(result.warnings[0]).toContain('1 heure');
  });
  test('explicitly reports the actual end when the last bucket is unavailable', async () => {
    const callWS = jest.fn().mockResolvedValue({ 'sensor.energy': samples.slice(0, 2) });
    const result = await fetchRangeEnergy({ states, callWS }, range, ['sensor.energy'], 'all', 'sensor.tariff');
    expect(result.range.end).toBe(origin + 5 * minute);
    expect(result.warnings.length).toBe(2);
  });
  test('never truncates a large missing end silently', async () => {
    const callWS = jest.fn().mockResolvedValue({ 'sensor.energy': samples.slice(0, 2) });
    await expect(fetchRangeEnergy({ states, callWS }, { ...range, end: range.end + minute },
      ['sensor.energy'], 'all', 'sensor.tariff')).rejects.toThrow('fin');
  });
  test('surfaces API failure', async () => {
    const callWS = jest.fn().mockRejectedValue(new Error('Recorder inaccessible'));
    await expect(fetchRangeEnergy({ states, callWS }, range, ['sensor.energy'], 'all', 'sensor.tariff')).rejects.toThrow('Recorder inaccessible');
  });
  test('rejects a power sensor instead of treating W as kWh', async () => {
    const invalid = { ...states['sensor.energy'], attributes: { unit_of_measurement: 'W', state_class: 'measurement' } };
    await expect(fetchRangeEnergy({ states: { 'sensor.energy': invalid }, callWS: jest.fn() },
      range, ['sensor.energy'], 'all', 'sensor.tariff')).rejects.toThrow('index');
  });
});
