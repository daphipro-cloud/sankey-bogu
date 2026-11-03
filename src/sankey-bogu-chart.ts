/*!
 * Sankey-BoGu Chart. Rendering derived from ha-sankey-chart (MIT).
 * Copyright (c) 2020 Custom cards for Home Assistant.
 * MIT license text is distributed alongside this bundle in LICENSE.
 */
import { LitElement, html, css, PropertyValues, TemplateResult } from 'lit';
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { customElement, property, state } from 'lit/decorators';
import { HomeAssistant, LovelaceCardEditor } from 'custom-card-helpers';
import { HassEntities } from 'home-assistant-js-websocket';
import { Config, SankeyChartConfig, SectionConfig } from './types';
import { convertNodesToSections, normalizeConfig } from './utils';
import { fetchRangeEnergy, fetchTariffCoverage, localInput, presetRange, RangeResult, TariffFilter, TimeRange, validateRange } from './bogu-range';
import './chart';
import { SankeyBoGuChartEditor } from './editor/index';

interface BoGuConfig extends SankeyChartConfig {
  range_start?: string;
  range_end?: string;
  tariff_filter?: TariffFilter;
  tariff_entity?: string;
}

interface RangeChangeDetail {
  start: number;
  end: number;
  tariff_filter?: TariffFilter;
}

type RangePreset = 'today' | 'yesterday' | 'night' | 'cycle';
type TimePickerTarget = 'start' | 'end';
type TimeWheel = 'hour' | 'minute';

const TIME_WHEEL_ROW_HEIGHT = 44;

@customElement('ha-sankey-chart-bogu')
export class SankeyBoGuChart extends LitElement {
  public static async getConfigElement(): Promise<LovelaceCardEditor> {
    return new SankeyBoGuChartEditor();
  }

  @property({ attribute: false }) public hass!: HomeAssistant;
  @state() private config?: Config;
  @state() private startDateInput = '';
  @state() private startTimeInput = '';
  @state() private endDateInput = '';
  @state() private endTimeInput = '';
  @state() private filter: TariffFilter = 'all';
  @state() private loading = false;
  @state() private error = '';
  @state() private result?: RangeResult;
  @state() private historicalStates: HassEntities = {};
  private tariffEntity = 'sensor.winky_periode_tarifaire_2';
  private entityIds: string[] = [];
  private requestId = 0;
  private initialLoad = true;
  private refreshTimer?: ReturnType<typeof setInterval>;
  private sizeObserver?: ResizeObserver;
  private readonly rangeChanged = (event: Event): void => {
    const { start, end, tariff_filter: filter } = (event as CustomEvent<RangeChangeDetail>).detail;
    this.startDateInput = localInput(new Date(start)).split('T')[0];
    this.startTimeInput = localInput(new Date(start)).split('T')[1];
    this.endDateInput = localInput(new Date(end)).split('T')[0];
    this.endTimeInput = localInput(new Date(end)).split('T')[1];
    if (filter !== undefined) this.filter = filter;
    this.invalidate();
    if (this.isConnected && this.config && this.hass) void this.load();
  };
  @state() private cardWidth = 768;

  public static getStubConfig(): BoGuConfig {
    return { type: 'custom:ha-sankey-chart-bogu', nodes: [], links: [], tariff_filter: 'all' };
  }

  public setConfig(input: BoGuConfig): void {
    if (!input || !input.nodes?.length) throw new Error('Configurer des nœuds et liens, comme dans Sankey Chart.');
    if (input.convert_units_to) throw new Error('Sankey-BoGu affiche uniquement l’énergie en kWh, sans conversion CO₂/prix.');
    const normalized = normalizeConfig({ ...input, energy_date_selection: false, unit_prefix: 'k' }, true);
    if (normalized.nodes.some(node => node.attribute || (node.type && !['entity', 'passthrough', 'remaining_parent_state', 'remaining_child_state'].includes(node.type)))) {
      throw new Error('Cette carte attend des nœuds d’énergie, sans attributs ni nœuds carbone.');
    }
    this.config = {
      ...normalized,
      sections: convertNodesToSections(normalized.nodes, normalized.links, normalized.sections as SectionConfig[]),
    };
    const ids = new Set<string>();
    normalized.nodes.forEach(node => {
      if (node.type === 'entity') {
        ids.add(node.entity_id || node.id);
        node.add_entities?.forEach(id => ids.add(id));
        node.subtract_entities?.forEach(id => ids.add(id));
      }
    });
    normalized.links.forEach(link => { if (link.value) ids.add(link.value); });
    this.entityIds = [...ids];
    const initial = presetRange('today');
    const [startDate, startTime] = localInput(input.range_start ? new Date(input.range_start) : new Date(initial.start)).split('T');
    const [endDate, endTime] = localInput(input.range_end ? new Date(input.range_end) : new Date(initial.end)).split('T');
    this.startDateInput = startDate;
    this.startTimeInput = startTime;
    this.endDateInput = endDate;
    this.endTimeInput = endTime;
    this.filter = input.tariff_filter || 'all';
    this.tariffEntity = input.tariff_entity || 'sensor.winky_periode_tarifaire_2';
    this.initialLoad = true;
    this.invalidate();
    if (this.isConnected) window.dispatchEvent(new Event('sankey-bogu-range-request'));
    if (this.initialLoad && this.hass && this.isConnected) void this.load();
  }

  public connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('sankey-bogu-range-change', this.rangeChanged);
    this.refreshTimer = setInterval(() => {
      if (!this.loading && this.config && this.hass) void this.load();
    }, 300000);
    this.sizeObserver = new ResizeObserver(entries => {
      this.cardWidth = entries[0]?.contentRect.width || this.clientWidth || 768;
    });
    this.sizeObserver.observe(this);
    window.dispatchEvent(new Event('sankey-bogu-range-request'));
    if (this.initialLoad && this.hass && this.config) void this.load();
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener('sankey-bogu-range-change', this.rangeChanged);
    clearInterval(this.refreshTimer);
    this.sizeObserver?.disconnect();
    this.requestId++;
    this.loading = false;
  }

  protected updated(changed: PropertyValues): void {
    super.updated(changed);
    if (changed.has('hass') && this.initialLoad && this.config && this.hass) void this.load();
  }

  private invalidate(): void {
    this.requestId++;
    this.result = undefined;
    this.historicalStates = {};
    this.error = '';
    this.loading = false;
  }

  private async load(): Promise<void> {
    if (!this.hass || !this.config) return;
    this.initialLoad = false;
    const request = ++this.requestId;
    this.loading = true;
    this.error = '';
    this.result = undefined;
    this.historicalStates = {};
    try {
      const result = await fetchRangeEnergy(this.hass, {
        start: new Date(`${this.startDateInput}T${this.startTimeInput}`).getTime(),
        end: new Date(`${this.endDateInput}T${this.endTimeInput}`).getTime(),
      }, this.entityIds, this.filter, this.tariffEntity);
      if (request !== this.requestId || !this.isConnected) return;
      const states: HassEntities = {};
      for (const id of this.entityIds) {
        states[id] = {
          ...this.hass.states[id],
          state: String(result.values[id]),
          attributes: { ...this.hass.states[id].attributes, unit_of_measurement: 'kWh' },
        };
      }
      this.historicalStates = states;
      this.result = result;
    } catch (error) {
      if (request !== this.requestId) return;
      this.error = error instanceof Error ? error.message : String(error);
      console.error('[Sankey-BoGu]', error);
    } finally {
      if (request === this.requestId) this.loading = false;
    }
  }

  public getCardSize(): number { return 8; }

  protected render(): TemplateResult {
    return html`<ha-card>
      ${this.loading || this.error || this.result?.warnings.length || this.result?.intervals.length === 0 ? html`<div class="controls">
        ${this.loading ? html`<p role="status">Calcul de la période…</p>` : ''}
        ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : ''}
        ${this.result ? html`
          ${this.result.warnings.map(warning => html`<p class="warning">${warning}</p>`)}
          ${!this.result.intervals.length ? html`<p>Aucune plage ${this.filter.toUpperCase()} sur cette période : énergie nulle.</p>` : ''}
        ` : ''}
      </div>` : ''}
      ${this.result ? html`<ha-sankey-chart-bogu-base
        .hass=${this.hass} .states=${this.historicalStates} .config=${this.config}
        .forceUpdateTs=${this.requestId} .width=${this.cardWidth}
      ></ha-sankey-chart-bogu-base>` : ''}
    </ha-card>`;
  }

  public static styles = css`
    :host { display: block; }
    .controls { padding: 16px; }
    p { font-size: .85rem; line-height: 1.5; }
    .error { color: var(--error-color, #db4437); }
    .warning { border-left: 3px solid var(--warning-color, #ff9800); padding-left: 8px; }
  `;
}

@customElement('ha-sankey-chart-bogu-range-picker')
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export class SankeyBoGuRangePicker extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;
  @state() private startDateInput = '';
  @state() private startTimeInput = '';
  @state() private endDateInput = '';
  @state() private endTimeInput = '';
  @state() private error = '';
  @state() private selectedPreset?: RangePreset;
  @state() private filter: TariffFilter = 'all';
  @state() private activeTimeTarget?: TimePickerTarget;
  @state() private draftHour = 0;
  @state() private draftMinute = 0;
  @state() private tariffLoading = false;
  @state() private tariffIntervals: TimeRange[] = [];
  @state() private tariffWarning = '';
  private tariffRequestId = 0;
  private pendingTariff?: TariffFilter;
  private tariffEntity = 'sensor.winky_periode_tarifaire_2';
  private tariffSearch?: { range: TimeRange; preset?: RangePreset };
  private wheelScrollTimer?: ReturnType<typeof setTimeout>;
  private readonly rangeRequested = (): void => this.applyRange(this.selectedPreset);

  public connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('sankey-bogu-range-request', this.rangeRequested);
    if (this.startDateInput && this.endDateInput) this.applyRange(this.selectedPreset);
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener('sankey-bogu-range-request', this.rangeRequested);
    clearTimeout(this.wheelScrollTimer);
    this.tariffRequestId++;
    this.tariffLoading = false;
    this.pendingTariff = undefined;
  }

  public static getStubConfig(): Pick<BoGuConfig, 'range_start' | 'range_end'> {
    return {};
  }

  public setConfig(config: Pick<BoGuConfig, 'range_start' | 'range_end' | 'tariff_filter' | 'tariff_entity'> = {}): void {
    this.resetTariffSearch();
    this.tariffEntity = config.tariff_entity || 'sensor.winky_periode_tarifaire_2';
    const initial = presetRange('today');
    [this.startDateInput, this.startTimeInput] = localInput(
      config.range_start ? new Date(config.range_start) : new Date(initial.start),
    ).split('T');
    [this.endDateInput, this.endTimeInput] = localInput(
      config.range_end ? new Date(config.range_end) : new Date(initial.end),
    ).split('T');
    this.filter = config.tariff_filter || 'all';
    this.selectedPreset = !config.range_start && !config.range_end ? 'today' : undefined;
    if (this.isConnected) this.applyRange(this.selectedPreset);
  }

  private changeInput(event: Event, which: 'startDate' | 'startTime' | 'endDate' | 'endTime'): void {
    this.resetTariffSearch();
    const value = (event.target as HTMLInputElement).value;
    if (which === 'startDate') this.startDateInput = value;
    else if (which === 'startTime') this.startTimeInput = value;
    else if (which === 'endDate') this.endDateInput = value;
    else this.endTimeInput = value;
    this.error = '';
    this.selectedPreset = undefined;
    this.applyRange();
  }

  private applyRange(preset?: RangePreset): void {
    const start = new Date(`${this.startDateInput}T${this.startTimeInput}`).getTime();
    const end = new Date(`${this.endDateInput}T${this.endTimeInput}`).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
      this.error = 'Choisir une date de début antérieure à la date de fin.';
      return;
    }
    this.error = '';
    this.selectedPreset = preset;
    window.dispatchEvent(new CustomEvent<RangeChangeDetail>('sankey-bogu-range-change', {
      detail: { start, end, tariff_filter: this.filter },
    }));
  }

  private choosePreset(preset: RangePreset): void {
    const filter = this.pendingTariff || this.filter;
    this.resetTariffSearch();
    const range = presetRange(preset);
    if (filter === 'all') {
      this.setRangeInputs(range);
      this.applyRange(preset);
    } else {
      void this.chooseTariff(filter, { range, preset });
    }
  }

  private resetTariffSearch(): void {
    this.tariffRequestId++;
    this.tariffLoading = false;
    this.pendingTariff = undefined;
    this.tariffSearch = undefined;
    this.tariffIntervals = [];
    this.tariffWarning = '';
  }

  private setRangeInputs(range: TimeRange): void {
    [this.startDateInput, this.startTimeInput] = localInput(new Date(range.start)).split('T');
    [this.endDateInput, this.endTimeInput] = localInput(new Date(range.end)).split('T');
  }

  private async chooseTariff(
    filter: TariffFilter,
    newSearch?: { range: TimeRange; preset?: RangePreset },
  ): Promise<void> {
    const request = ++this.tariffRequestId;
    this.tariffLoading = false;
    this.pendingTariff = undefined;
    this.closeTimePicker();
    if (filter === 'all') {
      const preset = this.tariffSearch?.preset ?? this.selectedPreset;
      if (this.tariffSearch) this.setRangeInputs(this.tariffSearch.range);
      this.tariffSearch = undefined;
      this.tariffIntervals = [];
      this.tariffWarning = '';
      this.filter = filter;
      this.applyRange(preset);
      return;
    }
    const search = newSearch || this.tariffSearch || {
      range: {
        start: new Date(`${this.startDateInput}T${this.startTimeInput}`).getTime(),
        end: new Date(`${this.endDateInput}T${this.endTimeInput}`).getTime(),
      },
      preset: this.selectedPreset,
    };
    this.error = '';
    try {
      validateRange(search.range);
      if (!this.hass) throw new Error('Connexion Home Assistant indisponible pour lire le tarif.');
      this.tariffLoading = true;
      this.pendingTariff = filter;
      const { intervals, unknownIntervals } = await fetchTariffCoverage(this.hass, search.range, filter, this.tariffEntity);
      if (request !== this.tariffRequestId || !this.isConnected) return;
      if (!intervals.length && unknownIntervals.length) {
        throw new Error('Historique du tarif incomplet : aucune plage confirmée pour ce tarif.');
      }
      if (!intervals.length) throw new Error(`Aucune plage ${filter.toUpperCase()} dans la période sélectionnée.`);
      this.tariffWarning = unknownIntervals.length
        ? 'Historique Winky incomplet : seules les plages confirmées sont affichées. Le calcul refuse les trous à l’intérieur de la période retenue.'
        : '';
      this.tariffSearch = search;
      this.tariffIntervals = intervals;
      // Inputs have minute precision; keep boundary seconds inside the filtered window.
      this.setRangeInputs({
        start: Math.floor(intervals[0].start / 60000) * 60000,
        end: Math.min(search.range.end, Math.ceil(intervals[intervals.length - 1].end / 60000) * 60000),
      });
      this.filter = filter;
      this.applyRange(search.preset);
    } catch (error) {
      if (request !== this.tariffRequestId || !this.isConnected) return;
      this.error = error instanceof Error ? error.message : String(error);
      console.error('[Sankey-BoGu]', error);
    } finally {
      if (request === this.tariffRequestId) {
        this.tariffLoading = false;
        this.pendingTariff = undefined;
      }
    }
  }

  private openTimePicker(target: TimePickerTarget): void {
    clearTimeout(this.wheelScrollTimer);
    const time = target === 'start' ? this.startTimeInput : this.endTimeInput;
    [this.draftHour, this.draftMinute] = time.split(':').map(Number);
    this.activeTimeTarget = target;
    void this.updateComplete.then(() => {
      const hourWheel = this.shadowRoot?.querySelector<HTMLElement>('.wheel-hour');
      const minuteWheel = this.shadowRoot?.querySelector<HTMLElement>('.wheel-minute');
      if (hourWheel) hourWheel.scrollTop = this.draftHour * TIME_WHEEL_ROW_HEIGHT;
      if (minuteWheel) minuteWheel.scrollTop = this.draftMinute * TIME_WHEEL_ROW_HEIGHT;
    });
  }

  private readWheelValues(): { hour: number; minute: number } {
    const hourWheel = this.shadowRoot?.querySelector<HTMLElement>('.wheel-hour');
    const minuteWheel = this.shadowRoot?.querySelector<HTMLElement>('.wheel-minute');
    const hour = Math.min(23, Math.max(0,
      Math.round((hourWheel?.scrollTop || 0) / TIME_WHEEL_ROW_HEIGHT)));
    const minute = Math.min(59, Math.max(0,
      Math.round((minuteWheel?.scrollTop || 0) / TIME_WHEEL_ROW_HEIGHT)));
    this.draftHour = hour;
    this.draftMinute = minute;
    return { hour, minute };
  }

  private handleWheelScroll(): void {
    clearTimeout(this.wheelScrollTimer);
    this.wheelScrollTimer = setTimeout(() => this.readWheelValues(), 120);
  }

  private handleWheelKeydown(event: KeyboardEvent, wheel: TimeWheel): void {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const change = event.key === 'ArrowUp' ? 1 : -1;
      const current = wheel === 'hour' ? this.draftHour : this.draftMinute;
      const maximum = wheel === 'hour' ? 23 : 59;
      const next = (current + change + maximum + 1) % (maximum + 1);
      if (wheel === 'hour') this.draftHour = next;
      else this.draftMinute = next;
      void this.updateComplete.then(() => {
        const element = this.shadowRoot?.querySelector<HTMLElement>(`.wheel-${wheel}`);
        if (element) element.scrollTop = next * TIME_WHEEL_ROW_HEIGHT;
      });
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : (wheel === 'hour' ? 23 : 59);
      if (wheel === 'hour') this.draftHour = next;
      else this.draftMinute = next;
      void this.updateComplete.then(() => {
        const element = this.shadowRoot?.querySelector<HTMLElement>(`.wheel-${wheel}`);
        if (element) element.scrollTop = next * TIME_WHEEL_ROW_HEIGHT;
      });
    }
  }

  private handleTimePickerKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.closeTimePicker();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      this.saveTimePicker();
    }
  }

  private closeTimePicker(): void {
    clearTimeout(this.wheelScrollTimer);
    this.activeTimeTarget = undefined;
  }

  private saveTimePicker(): void {
    if (!this.activeTimeTarget) return;
    clearTimeout(this.wheelScrollTimer);
    const { hour, minute } = this.readWheelValues();
    const value = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    this.resetTariffSearch();
    if (this.activeTimeTarget === 'start') this.startTimeInput = value;
    else this.endTimeInput = value;
    this.error = '';
    this.selectedPreset = undefined;
    this.closeTimePicker();
    this.applyRange();
  }

  private renderTimePicker(): TemplateResult {
    const wheels: { unit: TimeWheel; count: number; value: number; title: string }[] = [
      { unit: 'hour', count: 24, value: this.draftHour, title: 'Heure' },
      { unit: 'minute', count: 60, value: this.draftMinute, title: 'Minute' },
    ];
    return html`<div class="time-picker" role="dialog" aria-label="Régler l’heure"
      @keydown=${(event: KeyboardEvent) => this.handleTimePickerKeydown(event)}>
      <div class="wheel-headings">
        ${wheels.map(wheel => html`<span>${wheel.title}</span>`)}
      </div>
      <div class="wheel-columns">
        ${wheels.map(wheel => html`
          <div class="wheel wheel-${wheel.unit}" role="spinbutton" tabindex="0"
            aria-label=${wheel.title}
            aria-valuemin="0" aria-valuemax=${wheel.count - 1} aria-valuenow=${wheel.value}
            aria-valuetext=${String(wheel.value).padStart(2, '0')}
            @scroll=${() => this.handleWheelScroll()}
            @keydown=${(event: KeyboardEvent) => this.handleWheelKeydown(event, wheel.unit)}>
            ${Array.from({ length: wheel.count }, (_, value) => html`
              <div class="wheel-option" ?data-selected=${value === wheel.value} aria-hidden="true">
                ${String(value).padStart(2, '0')}
              </div>
            `)}
          </div>
        `)}
      </div>
      <div class="time-picker-actions">
        <button class="cancel-time" @click=${() => this.closeTimePicker()}>Annuler</button>
        <button class="confirm-time" @click=${() => this.saveTimePicker()}>Valider</button>
      </div>
    </div>`;
  }

  protected render(): TemplateResult {
    return html`<ha-card>
      <div class="period-band" aria-label="Choisir la période du Sankey BoGu">
        <div class="period-heading">
          <ha-icon icon="mdi:calendar-range"></ha-icon>
          <h2>Période du Sankey</h2>
        </div>
        <div class="period-fields">
          <div class="period-group">
            <span class="period-label">Du</span>
            <label><span class="field-label">Date</span><input name="start-date" type="date" aria-label="Date de début" .value=${this.startDateInput} @change=${(e: Event) => this.changeInput(e, 'startDate')}></label>
            <label><span class="field-label">Heure</span><button class="time-field" aria-label=${`Heure de début : ${this.startTimeInput}`}
              aria-haspopup="dialog" aria-expanded=${this.activeTimeTarget === 'start'}
              @click=${() => this.openTimePicker('start')}>
              <span>${this.startTimeInput}</span><ha-icon icon="mdi:clock-outline"></ha-icon>
            </button></label>
            ${this.activeTimeTarget === 'start' ? this.renderTimePicker() : ''}
          </div>
          <div class="period-group">
            <span class="period-label">Au</span>
            <label><span class="field-label">Date</span><input name="end-date" type="date" aria-label="Date de fin" .value=${this.endDateInput} @change=${(e: Event) => this.changeInput(e, 'endDate')}></label>
            <label><span class="field-label">Heure</span><button class="time-field" aria-label=${`Heure de fin : ${this.endTimeInput}`}
              aria-haspopup="dialog" aria-expanded=${this.activeTimeTarget === 'end'}
              @click=${() => this.openTimePicker('end')}>
              <span>${this.endTimeInput}</span><ha-icon icon="mdi:clock-outline"></ha-icon>
            </button></label>
            ${this.activeTimeTarget === 'end' ? this.renderTimePicker() : ''}
          </div>
        </div>
        <div class="period-footer">
          <div class="presets">
            <button class="preset" aria-pressed=${this.selectedPreset === 'night'}
              @click=${() => this.choosePreset('night')}>22 h–6 h</button>
            <button class="preset" aria-pressed=${this.selectedPreset === 'cycle'}
              @click=${() => this.choosePreset('cycle')}>Cycle depuis 6 h</button>
            <button class="preset" aria-pressed=${this.selectedPreset === 'today'}
              @click=${() => this.choosePreset('today')}>Aujourd’hui</button>
            <button class="preset" aria-pressed=${this.selectedPreset === 'yesterday'}
              @click=${() => this.choosePreset('yesterday')}>Hier</button>
          </div>
          <div class="tariffs" role="group" aria-label="Tarif">
            <button class="preset tariff" aria-pressed=${this.filter === 'all'}
              @click=${() => void this.chooseTariff('all')}>Tout</button>
            <button class="preset tariff" aria-pressed=${this.filter === 'hc'}
              @click=${() => void this.chooseTariff('hc')}>HC</button>
            <button class="preset tariff" aria-pressed=${this.filter === 'hp'}
              @click=${() => void this.chooseTariff('hp')}>HP</button>
          </div>
        </div>
        ${this.tariffLoading ? html`<p role="status">Recherche des plages tarifaires…</p>` : ''}
        ${!this.tariffLoading && this.tariffWarning ? html`<p class="tariff-warning" role="status">${this.tariffWarning}</p>` : ''}
        ${!this.tariffLoading && this.tariffIntervals.length ? html`
          <details class="tariff-intervals">
            <summary>${this.tariffIntervals.length} plage(s) ${this.filter.toUpperCase()} trouvée(s)</summary>
            <ul>${this.tariffIntervals.map(interval => html`
              <li>${new Date(interval.start).toLocaleString()} → ${new Date(interval.end).toLocaleString()}</li>
            `)}</ul>
          </details>
        ` : ''}
        ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : ''}
      </div>
    </ha-card>`;
  }

  public static styles = css`
    :host { display: block; }
    .period-band { position: relative; padding: 14px 16px; border: 1px solid var(--divider-color);
      border-radius: 10px; background: var(--card-background-color); }
    .period-heading { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
    .period-heading ha-icon { color: var(--primary-color); }
    h2 { margin: 0; font-size: 1rem; font-weight: 600; }
    .period-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
    .period-group { position: relative; display: grid; grid-template-columns: auto minmax(0, 1fr) 112px;
      gap: 8px; align-items: end; }
    .period-label { padding: 0 0 10px 2px; font-size: .9rem; font-weight: 600; }
    label { display: flex; flex-direction: column; min-width: 0; gap: 4px; font-size: .85rem; }
    input[type="date"] { width: 100%; min-width: 0; }
    input, button { font: inherit; min-height: 44px; box-sizing: border-box; padding: 8px;
      border-radius: 6px; color: var(--primary-text-color); background: var(--card-background-color);
      border: 1px solid var(--divider-color); }
    button { cursor: pointer; }
    .time-field { display: flex; width: 100%; align-items: center; justify-content: space-between;
      gap: 8px; border-radius: 14px; font-variant-numeric: tabular-nums; }
    .time-field ha-icon { color: var(--primary-color); }
    .time-picker { position: absolute; z-index: 4; top: calc(100% + 8px); right: 0;
      width: min(276px, calc(100vw - 56px)); padding: 12px; border: 1px solid var(--divider-color);
      border-radius: 24px; color: var(--primary-text-color); background: var(--card-background-color);
      box-shadow: 0 12px 32px rgba(0, 0, 0, .28); }
    .wheel-headings, .wheel-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    .wheel-headings { margin-bottom: 4px; color: var(--secondary-text-color); font-size: .75rem; text-align: center; }
    .wheel { position: relative; box-sizing: border-box; height: 220px; padding-block: 88px;
      overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none;
      scroll-snap-type: y mandatory; touch-action: pan-y; }
    .wheel::-webkit-scrollbar { display: none; }
    .wheel::before { position: absolute; z-index: 0; top: 88px; right: 2px; left: 2px; height: 44px;
      border: 1px solid color-mix(in srgb, var(--primary-color) 25%, transparent);
      border-radius: 14px; background: color-mix(in srgb, var(--primary-color) 12%, transparent);
      content: ''; pointer-events: none; }
    .wheel-option { position: relative; z-index: 1; display: flex; height: 44px; align-items: center;
      justify-content: center; box-sizing: border-box; color: var(--secondary-text-color);
      font-size: 1rem; font-variant-numeric: tabular-nums; scroll-snap-align: center; }
    .wheel-option[data-selected] { color: var(--primary-text-color); font-size: 1.1rem; font-weight: 700; }
    .time-picker-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 8px; }
    .time-picker-actions button { min-height: 38px; padding: 6px 12px; border-radius: 999px; }
    .cancel-time { border-color: transparent; background: transparent; }
    .confirm-time { color: var(--text-primary-color, #fff); background: var(--primary-color); border-color: var(--primary-color); }
    .period-footer { display: flex; flex-wrap: wrap; justify-content: space-between;
      align-items: center; gap: 10px; margin-top: 12px; }
    .presets, .tariffs { display: flex; flex-wrap: wrap; gap: 8px; }
    .preset { min-height: 36px; padding: 6px 14px; border-radius: 999px;
      border-color: var(--primary-color); color: var(--primary-color);
      background: transparent; font-size: .9rem; font-weight: 500;
      transition: background-color 120ms ease, color 120ms ease, box-shadow 120ms ease; }
    .preset:hover { background: color-mix(in srgb, var(--primary-color) 12%, transparent); }
    .preset[aria-pressed="true"] { color: var(--text-primary-color, #fff);
      background: var(--primary-color); box-shadow: 0 1px 3px rgba(0, 0, 0, .22); }
    .error { margin: 10px 0 0; color: var(--error-color, #db4437); font-size: .85rem; }
    .tariff-intervals { margin-top: 8px; font-size: .85rem; color: var(--secondary-text-color); }
    .tariff-warning { color: var(--warning-color, #ff9800); font-size: .85rem; }
    .tariff-intervals summary { cursor: pointer; }
    .tariff-intervals ul { padding-left: 20px; margin: 6px 0 0; }
    @media (max-width: 700px) {
      .period-band { padding: 10px; }
      .period-heading { margin-bottom: 8px; }
      .period-fields { grid-template-columns: minmax(0, 1fr); gap: 6px; }
      .period-group { grid-template-columns: 24px minmax(0, 1fr) 96px; gap: 6px; align-items: center; }
      .period-label { padding: 0; }
      .field-label { display: none; }
      .time-field { gap: 4px; border-radius: 6px; }
      .time-picker { right: 0; box-sizing: border-box; width: min(276px, 100%); }
      .period-footer { align-items: stretch; gap: 6px; margin-top: 8px; }
      .presets { display: grid; width: 100%; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
      .presets button { min-width: 0; padding-inline: 8px; }
      .tariffs { gap: 6px; }
    }
  `;
}

declare global {
  interface Window { customCards?: { type: string; name: string; description: string }[] }
}
window.customCards = window.customCards || [];
window.customCards.push({
  type: 'ha-sankey-chart-bogu',
  name: 'ha-sankey-chart-bogu',
  description: 'Énergie sur une plage date/heure, avec filtre historique HC/HP.',
});
window.customCards.push({
  type: 'ha-sankey-chart-bogu-range-picker',
  name: 'ha-sankey-chart-bogu — choix de période',
  description: 'Bandeau autonome de sélection date/heure pour ha-sankey-chart-bogu.',
});

class LegacySankeyBoGuChart extends SankeyBoGuChart {}
class LegacySankeyBoGuRangePicker extends SankeyBoGuRangePicker {}
if (!customElements.get('sankey-bogu-chart')) customElements.define('sankey-bogu-chart', LegacySankeyBoGuChart);
if (!customElements.get('sankey-bogu-range-picker')) customElements.define('sankey-bogu-range-picker', LegacySankeyBoGuRangePicker);

export default SankeyBoGuChart;
