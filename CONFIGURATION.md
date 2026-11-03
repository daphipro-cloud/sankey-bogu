# ha-sankey-chart-bogu configuration

Sankey-BoGu uses the renderer and graph format from
[MindFreeze/ha-sankey-chart](https://github.com/MindFreeze/ha-sankey-chart),
with its own historical energy calculation and date/time picker.
See [installation](README.md#bogu-installation) and [migration](MIGRATION.md).

## Complete example

Place both cards in a vertical stack and replace the example entity IDs:

```yaml
type: vertical-stack
cards:
  - type: custom:ha-sankey-chart-bogu-range-picker
    tariff_filter: all
    tariff_entity: sensor.winky_periode_tarifaire_2
  - type: custom:ha-sankey-chart-bogu
    title: Energy flows
    height: 400
    round: 2
    show_names: true
    show_states: true
    show_units: true
    tariff_entity: sensor.winky_periode_tarifaire_2
    nodes:
      - id: sensor.house_energy
        section: 0
      - id: sensor.device_energy
        section: 1
    links:
      - source: sensor.house_energy
        target: sensor.device_energy
```

Each source must exist, use Wh/kWh/MWh, and have recorder cumulative sum
statistics with `state_class: total` or `total_increasing`. The card displays
historical energy in kWh, not current sensor values. Energy totals may reset
if Home Assistant's recorder maintains valid sum statistics across those resets.

## BoGu options

| Option | Cards | Default | Meaning |
| --- | --- | --- | --- |
| `range_start` | Picker, chart | Today at local midnight | Initial ISO date/time. Prefer an explicit timezone offset. |
| `range_end` | Picker, chart | 10 minutes before now | Initial end, strictly after the start. Future ends are rejected by calculation. |
| `tariff_filter` | Picker, chart | `all` | `all`, `hc`, or `hp`. Initial configuration sets the filter; clicking HC/HP also adjusts the fields from history. |
| `tariff_entity` | Picker, chart | `sensor.winky_periode_tarifaire_2` | Historical tariff source. Configure the same entity on both cards. |

With a picker present, its range and tariff override the chart's configuration,
including when the chart reconnects. Synchronization uses page-wide events:
multiple pickers are not independent and can update all BoGu charts on the page.
The legacy `custom:sankey-bogu-chart` and
`custom:sankey-bogu-range-picker` tags remain available as aliases.

The visual editor configures the chart's graph and display. The picker is
configured in YAML; its date/time and tariff controls are available on the dashboard.

## Graph and rendering

Use explicit `nodes[]` and `links[]`, with optional `sections[]`:

- `node.id` identifies the graph node; `node.entity_id`, if provided, selects
  the actual energy entity. Links still refer to the graph ID.
- `node.section` is a zero-based section index.
- Supported node types are `entity` (default), `passthrough`,
  `remaining_parent_state`, and `remaining_child_state`.
- `add_entities` and `subtract_entities` refer to additional energy indexes,
  which must also have valid recorder statistics.
- Link `source` and `target` are node IDs. An optional `value` references an
  energy entity with statistics, not a literal energy amount.
- Labels, icons, colors, layout, sorting and remaining-energy rendering follow
  the inherited [graph reference](README.md#nodes-object).

BoGu requires explicit graph configuration. It does not support upstream
autoconfiguration, power/water/gas data, entity attributes, carbon nodes,
or CO2/price conversions. It does not use the upstream Energy Dashboard date
collection or relative `time_period_from`/`time_period_to` options.
Missing source entities fail validation even if upstream
`ignore_missing_entities` is enabled. Units are normalized to kWh.

## Period and tariff buttons

| Button | Search period before tariff adjustment |
| --- | --- |
| Aujourd'hui | Local midnight through 10 minutes before the click |
| Hier | Yesterday's local midnight through today's local midnight |
| 22 h-6 h | Last complete night during daytime; current night through now before 06:00 or after 22:00 |
| Cycle depuis 6 h | Most recent local 06:00 through now |

These shortcut hours are convenience windows, not assumed tariff schedules.
HC/HP comes from recorded tariff states, not an RTE Tempo color calendar.
Recognized states are `HC BLEU`, `HC BLANC`, `HC ROUGE`, and the corresponding
`HP` states, ignoring case and surrounding whitespace.

Clicking HC/HP searches that window and fills the fields from the first
confirmed matching interval's start through the last matching interval's end.
The filter excludes intervening intervals of the other tariff. Switching tariffs
reuses the original search window; Tout restores it. A period shortcut retains
the active tariff and performs a new lookup. Manual date/time edits establish
a new window and clear the period shortcut, while retaining the tariff filter.

The expandable list shows the actual matching intervals, including seconds.
Input times are rounded outward to minute precision; the calculation still
filters using the actual tariff transitions. HC split between morning and evening
can leave both displayed times at 00:00 on a midnight-to-midnight window.

## Accuracy and troubleshooting

- **Orange Winky warning:** some portions of the search window have unknown
  tariff history. Confirmed intervals remain selectable. This is not necessarily
  a calculation error.
- **Red incomplete tariff error:** the retained calculation window includes
  unknown/missing tariff history. Choose a narrower covered period or Tout.
  Unknown time is never silently assigned to HC or HP.
- **No confirmed tariff interval:** check the entity, recorded state format and
  period. Energy statistics alone do not establish which tariff was active.
- **Recent end unavailable:** recorder statistics can lag. The chart reports
  the actual computed end when the lag is within one statistics step; larger
  missing coverage is an error.
- **Older periods:** hourly statistics may survive after five-minute statistics
  and tariff state history have been purged. HC/HP still requires tariff history.
- **Unexpected values:** statistics buckets are interpolated proportionally at
  time boundaries. This is an estimate, not second-level metering. Avoid adding
  an appliance twice when its energy is already included in another node.
- **No visible update after deployment:** replace the file in
  `/config/www/sankey-bogu/`, change `?v=` on the JavaScript resource in Home
  Assistant's resource settings, then close and reopen the dashboard. Do not
  add a second resource URL for the same module.

Automatic recalculation occurs every five minutes without advancing the selected
end. Click Aujourd'hui or another current-period shortcut to refresh that end.

## Development and attribution

```sh
npm ci
npm run test:bogu
npm run typecheck
npm run build
npm test -- --runInBand
```

`npm start` serves the watched bundle at
`http://127.0.0.1:3000/sankey-bogu-chart.js`.
Full locale-formatting tests require Node.js internationalization data for the
tested locales, including German and Swiss German.

The [original MIT license](LICENSE) and copyright notices must accompany
redistribution. The inherited images and reference examples in [README](README.md)
illustrate the original card; they are not screenshots of the BoGu picker.
