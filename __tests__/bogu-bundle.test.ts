import { readFileSync } from 'fs';
import { resolve } from 'path';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';

describe('BoGu production bundle', () => {
  test('coexists with the upstream bundle and renders the selected energy', async () => {
    Object.defineProperty(window, 'ResizeObserver', {
      configurable: true,
      value: class {
        observe(): void { /* jsdom has no layout */ }
        disconnect(): void { /* jsdom has no layout */ }
      },
    });
    const evaluateModule = (source: string) => {
      const compiled = transpileModule(source, { compilerOptions: {
        module: ModuleKind.CommonJS, target: ScriptTarget.ES2020,
      } }).outputText;
      window.eval(`(function(exports) { ${compiled}\n })({})`);
    };
    const upstreamBundle = process.env.UPSTREAM_SANKEY_BUNDLE;
    if (upstreamBundle) {
      evaluateModule(readFileSync(upstreamBundle, 'utf8'));
    } else {
      customElements.define('sankey-chart', class extends HTMLElement {});
      customElements.define('sankey-chart-base', class extends HTMLElement {});
    }
    [
      'sankey-chart-editor',
      'sankey-chart-section-editor',
      'sankey-chart-entity-editor',
    ].forEach(name => {
      if (!customElements.get(name)) customElements.define(name, class extends HTMLElement {});
    });
    const upstream = customElements.get('sankey-chart');
    expect(upstream).toBeDefined();
    evaluateModule(readFileSync(resolve(__dirname, '../dist/sankey-bogu-chart.js'), 'utf8'));
    expect(customElements.get('sankey-chart')).toBe(upstream);
    expect(customElements.get('ha-sankey-chart-bogu')).toBeDefined();
    expect(customElements.get('ha-sankey-chart-bogu-editor')).toBeDefined();
    expect(customElements.get('ha-sankey-chart-bogu-entity-editor')).toBeDefined();
    expect(customElements.get('sankey-bogu-chart')).toBeDefined();
    expect(customElements.get('sankey-bogu-chart-editor')).toBeDefined();
    expect(customElements.get('sankey-bogu-chart-entity-editor')).toBeDefined();
    interface TestCard extends HTMLElement {
      hass: unknown;
      setConfig(config: unknown): void;
      updateComplete: Promise<boolean>;
    }
    const card = document.createElement('ha-sankey-chart-bogu') as TestCard;
    const start = Date.parse('2026-10-31T00:00:00Z');
    const callWS = jest.fn().mockResolvedValue({
      'sensor.test': [
        { start: start - 300000, end: start, sum: 10 },
        { start, end: start + 300000, sum: 13 },
      ],
    });
    card.hass = {
      callWS,
      states: {
        'sensor.test': {
          entity_id: 'sensor.test', state: '999999',
          attributes: { unit_of_measurement: 'kWh', state_class: 'total_increasing' },
        },
      },
    };
    card.setConfig({
      type: 'custom:ha-sankey-chart-bogu',
      range_start: new Date(start).toISOString(),
      range_end: new Date(start + 300000).toISOString(),
      nodes: [{ id: 'sensor.test', type: 'entity', section: 0 }],
      links: [],
    });
    document.body.appendChild(card);
    await card.updateComplete;
    await new Promise(resolve => setTimeout(resolve, 0));
    await card.updateComplete;
    const renderer = card.shadowRoot?.querySelector('ha-sankey-chart-bogu-base');
    expect(renderer).not.toBeNull();
    expect(callWS).toHaveBeenCalledWith(expect.objectContaining({ statistic_ids: ['sensor.test'] }));
    expect((renderer as HTMLElement & { states: Record<string, { state: string }> }).states['sensor.test'].state).toBe('3');
    card.remove();
  });
});
