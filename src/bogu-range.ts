import { HomeAssistant } from 'custom-card-helpers';

export type TariffFilter = 'all' | 'hc' | 'hp';
export interface TimeRange { start: number; end: number }
export interface SumSample { start: number; end: number; sum?: number | null }
export interface HistorySample { s: string; lu: number; lc?: number }
export interface RangeResult {
  values: Record<string, number>;
  range: TimeRange;
  intervals: TimeRange[];
  resolution: '5minute' | 'hour';
  warnings: string[];
}

export function validateRange(range: TimeRange, now = Date.now()): void {
  if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start >= range.end) {
    throw new Error('Choisir une date de début antérieure à la date de fin.');
  }
  if (range.end > now + 1000) throw new Error('La période ne peut pas se terminer dans le futur.');
}

export function tariffOf(signal: string): 'hc' | 'hp' | undefined {
  const normalized = signal.trim().toUpperCase();
  if (!/^(HC|HP) (BLEU|BLANC|ROUGE)$/.test(normalized)) return undefined;
  return normalized.startsWith('HC ') ? 'hc' : 'hp';
}

export function tariffCoverage(history: HistorySample[], range: TimeRange, filter: TariffFilter): {
  intervals: TimeRange[]; unknownIntervals: TimeRange[];
} {
  if (filter === 'all') return { intervals: [range], unknownIntervals: [] };
  const sorted = [...history].sort((a, b) => a.lu - b.lu);
  let signal: string | undefined;
  let cursor = range.start;
  const intervals: TimeRange[] = [];
  const unknownIntervals: TimeRange[] = [];
  const append = (end: number) => {
    if (end <= cursor) return;
    const tariff = signal === undefined ? undefined : tariffOf(signal);
    if (!tariff) {
      unknownIntervals.push({ start: cursor, end });
    }
    if (tariff === filter) intervals.push({ start: cursor, end });
    cursor = end;
  };
  for (const sample of sorted) {
    const time = sample.lu * 1000;
    if (time <= range.start) {
      signal = sample.s;
    } else if (time < range.end) {
      append(time);
      signal = sample.s;
    } else {
      break;
    }
  }
  append(range.end);
  return { intervals, unknownIntervals };
}

export function tariffIntervals(history: HistorySample[], range: TimeRange, filter: TariffFilter): TimeRange[] {
  const coverage = tariffCoverage(history, range, filter);
  if (coverage.unknownIntervals.length) {
    throw new Error('Historique du tarif incomplet ou indéterminé sur cette période. Choisir « Tout » ou une période couverte par Winky.');
  }
  return coverage.intervals;
}

export async function fetchTariffCoverage(
  hass: Pick<HomeAssistant, 'callWS'>,
  range: TimeRange,
  filter: TariffFilter,
  tariffEntity: string,
): Promise<ReturnType<typeof tariffCoverage>> {
  if (filter === 'all') return { intervals: [range], unknownIntervals: [] };
  const response = await hass.callWS<Record<string, HistorySample[]>>({
    type: 'history/history_during_period',
    start_time: new Date(range.start).toISOString(),
    end_time: new Date(range.end).toISOString(),
    entity_ids: [tariffEntity],
    minimal_response: true,
    no_attributes: true,
  });
  return tariffCoverage(response[tariffEntity] || [], range, filter);
}

export async function fetchTariffIntervals(
  hass: Pick<HomeAssistant, 'callWS'>,
  range: TimeRange,
  filter: TariffFilter,
  tariffEntity: string,
): Promise<TimeRange[]> {
  const coverage = await fetchTariffCoverage(hass, range, filter, tariffEntity);
  if (coverage.unknownIntervals.length) {
    throw new Error('Historique du tarif incomplet ou indéterminé sur cette période. Choisir « Tout » ou une période couverte par Winky.');
  }
  return coverage.intervals;
}

export function sumForIntervals(samples: SumSample[], intervals: TimeRange[], maxStep: number): number {
  const points = [...samples].sort((a, b) => a.end - b.end);
  let total = 0;
  for (const interval of intervals) {
    if (!points.length || points[0].end > interval.start || points[points.length - 1].end < interval.end) {
      throw new Error('Les statistiques ne couvrent pas les limites de la période.');
    }
    let covered = interval.start;
    for (let index = 1; index < points.length && covered < interval.end; index++) {
      const previous = points[index - 1];
      const current = points[index];
      const start = Math.max(interval.start, previous.end);
      const end = Math.min(interval.end, current.end);
      if (end <= start) continue;
      if (start > covered || current.end - previous.end > maxStep + 1000) {
        throw new Error('Trou dans les statistiques : impossible de calculer toute la période sélectionnée.');
      }
      if (typeof previous.sum !== 'number' || typeof current.sum !== 'number'
        || !Number.isFinite(previous.sum) || !Number.isFinite(current.sum)) {
        throw new Error('Statistiques d’énergie absentes ou invalides.');
      }
      const growth = current.sum - previous.sum;
      if (growth < -0.000001) throw new Error('Le cumul statistique diminue : vérifier les statistiques Home Assistant.');
      total += Math.max(0, growth) * (end - start) / (current.end - previous.end);
      covered = end;
    }
    if (covered < interval.end) throw new Error('Les statistiques ne couvrent pas les limites de la période.');
  }
  return total;
}

export async function fetchRangeEnergy(
  hass: Pick<HomeAssistant, 'callWS' | 'states'>,
  requested: TimeRange,
  entityIds: string[],
  filter: TariffFilter,
  tariffEntity: string,
): Promise<RangeResult> {
  validateRange(requested);
  if (!['all', 'hc', 'hp'].includes(filter)) throw new Error('Filtre tarifaire invalide.');
  if (!entityIds.length) throw new Error('Configurer les nœuds et les liens du Sankey.');
  for (const id of entityIds) {
    const entity = hass.states[id];
    if (!entity) throw new Error(`Entité absente : ${id}`);
    if (!['Wh', 'kWh', 'MWh'].includes(entity.attributes.unit_of_measurement || '')
      || !['total', 'total_increasing'].includes(entity.attributes.state_class || '')) {
      throw new Error(`La source ${id} doit être un index d’énergie Wh/kWh/MWh avec statistiques de cumul.`);
    }
  }
  type Statistics = Record<string, SumSample[]>;
  const fetchStats = async (period: '5minute' | 'hour'): Promise<Statistics> => {
    const response = await hass.callWS<Statistics>({
    type: 'recorder/statistics_during_period',
    start_time: new Date(requested.start - 2 * 3600000).toISOString(),
    end_time: new Date(Math.min(Date.now(), requested.end + 2 * 3600000)).toISOString(),
    statistic_ids: entityIds,
    period,
    types: ['sum'],
    units: { energy: 'kWh' },
    });
    const completed: Statistics = {};
    for (const id of entityIds) {
      completed[id] = (response[id] || []).filter(sample => sample.end <= Date.now());
    }
    return completed;
  };
  let resolution: '5minute' | 'hour' = '5minute';
  let statistics = await fetchStats(resolution);
  const coversStart = (data: Statistics) => entityIds.every(id => {
    const samples = data[id];
    return samples?.length >= 2 && samples[0].end <= requested.start;
  });
  if (!coversStart(statistics)) {
    resolution = 'hour';
    statistics = await fetchStats(resolution);
  }
  if (!coversStart(statistics)) {
    throw new Error('Statistiques absentes au début de la période pour : '
      + entityIds.filter(id => !statistics[id]?.length || statistics[id][0].end > requested.start).join(', '));
  }
  const lastEnd = Math.min(...entityIds.map(id => statistics[id][statistics[id].length - 1].end));
  const range = { start: requested.start, end: Math.min(requested.end, lastEnd) };
  if (range.end <= range.start) throw new Error('Aucune statistique complète dans cette période.');
  const step = resolution === '5minute' ? 300000 : 3600000;
  if (requested.end - range.end > step + 1000) {
    throw new Error('Statistiques manquantes à la fin de la période. Choisir une fin plus ancienne.');
  }
  const warnings = [
    `Résolution ${resolution === '5minute' ? '5 minutes' : '1 heure'} : interpolation proportionnelle aux limites et aux changements de tarif. Ce n’est pas une mesure à la seconde.`,
  ];
  if (range.end < requested.end) {
    warnings.push(`Données calculées jusqu’au ${new Date(range.end).toLocaleString()} ; la fin demandée n’est pas encore disponible pour toutes les sources.`);
  }
  const intervals = await fetchTariffIntervals(hass, range, filter, tariffEntity);
  const values: Record<string, number> = {};
  for (const id of entityIds) {
    try {
      // Recorder's sum survives source resets (notably daily SEM/OmniBattery).
      values[id] = sumForIntervals(statistics[id], intervals, step);
    } catch (error) {
      throw new Error(`${id} : ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { values, range, intervals, resolution, warnings };
}

export function localInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function presetRange(preset: 'today' | 'yesterday' | 'night' | 'cycle', now = new Date()): TimeRange {
  const start = new Date(now);
  const end = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (preset === 'yesterday') {
    end.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - 1);
  } else if (preset === 'today') {
    const bufferedEnd = new Date(now.getTime() - 10 * 60 * 1000);
    if (bufferedEnd > start) end.setTime(bufferedEnd.getTime());
  } else if (preset === 'night') {
    start.setHours(22);
    if (now.getHours() < 22) start.setDate(start.getDate() - 1);
    if (now.getHours() >= 6 && now.getHours() < 22) end.setHours(6, 0, 0, 0);
  } else if (preset === 'cycle') {
    start.setHours(6);
    if (now.getHours() < 6) start.setDate(start.getDate() - 1);
  }
  return { start: start.getTime(), end: end.getTime() };
}
