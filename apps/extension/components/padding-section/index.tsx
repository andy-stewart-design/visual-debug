import { createEffect, createSignal, type Accessor } from 'solid-js';
import type { PaddingValues } from '../../lib/style-edit';
import { parsePaddingInput } from '../../lib/style-edit';
import { paddingTargetKey, type PaddingTarget } from '../../lib/padding-target';
import type { SidebarPresentation } from '../../lib/sidebar-state';
import {
  choosePaddingMode,
  paddingFields,
  paddingGroupText,
  PADDING_MODE_LABELS,
  type PaddingField,
  type PaddingMode,
} from '../../lib/padding-group';
import {
  isPaddingPreviewActive,
  updatePaddingPreviewInteraction,
  type PaddingPreviewInteraction,
} from '../../lib/padding-preview-interaction';
import { createPaddingDraft, type PaddingDraft } from '../../lib/padding-draft';
import s from './styles.module.css';

type PaddingSectionProps = {
  presentation: Accessor<SidebarPresentation>;
  onPreview: (visible: boolean) => void;
  onEdit: (sides: PaddingValues) => string | undefined;
};

export default function PaddingSection(props: PaddingSectionProps) {
  const presentation = () => props.presentation();
  const selection = () => {
    const view = presentation().view;
    return view?.selection ?? view?.state?.selection;
  };
  const enabled = () =>
    presentation().status === 'active' && selection() !== undefined;
  const [interaction, setInteraction] = createSignal<PaddingPreviewInteraction>(
    { hovered: false, focused: false },
  );
  const [mode, setMode] = createSignal<PaddingMode>('independent');
  const [draft, setDraft] = createSignal<PaddingDraft | undefined>();
  const editor = createPaddingDraft(setDraft);
  const active = () => isPaddingPreviewActive(interaction());
  const target = (): PaddingTarget | undefined => {
    const view = presentation().view;
    const current = view?.selection ?? view?.state?.selection;
    if (view?.tabId === undefined || view.state === undefined || current === undefined) return undefined;
    return {
      tabId: view.tabId,
      documentId: view.state.identity.documentId,
      selectionId: current.selectionId,
    };
  };
  const currentTargetKey = () => paddingTargetKey(target());
  let lastTargetKey: string | undefined;

  createEffect(() => ({ current: selection(), key: currentTargetKey() }), ({ current, key }) => {
    if (key !== lastTargetKey) {
      lastTargetKey = key;
      editor.clear();
      if (current) setMode(choosePaddingMode(current.computedStyle.padding));
    }
  });

  createEffect(() => ({ visible: active() && enabled(), key: currentTargetKey() }), ({ visible }) => {
    props.onPreview(visible);
  });

  const field = (key: PaddingField) => paddingFields(mode()).find((item) => item.key === key);
  const confirmed = (key: PaddingField) => {
    if (!enabled()) return '';
    const current = selection();
    const item = field(key);
    return current && item ? paddingGroupText(current.computedStyle.padding, item.sides) : '';
  };
  const shown = (key: PaddingField) => {
    const current = draft();
    return current?.field === key ? current.text : confirmed(key);
  };
  const sidesFor = (key: PaddingField, value: number): PaddingValues => {
    const item = field(key);
    if (!item) return {};
    return Object.fromEntries(item.sides.map((side) => [side, value])) as PaddingValues;
  };
  const send = (key: PaddingField, text: string) => {
    editor.write(key, text);
    const value = parsePaddingInput(text);
    if (value === undefined || !enabled()) return;
    const sides = sidesFor(key, value);
    if (Object.keys(sides).length === 0) return;
    // ACKs update computed readback, not this field's active edit.
    props.onEdit(sides);
  };
  const normalize = (key: PaddingField, input: HTMLInputElement) => {
    input.value = confirmed(key);
    editor.clear(key);
  };
  const changeMode = (next: PaddingMode) => {
    setMode(next);
    editor.clear();
  };

  return (
    <section
      class={s.section}
      aria-labelledby="padding-heading"
      onPointerEnter={() =>
        setInteraction((state) =>
          updatePaddingPreviewInteraction(state, { type: 'pointer-enter' }),
        )
      }
      onPointerLeave={() =>
        setInteraction((state) =>
          updatePaddingPreviewInteraction(state, { type: 'pointer-leave' }),
        )
      }
      onFocusIn={() =>
        setInteraction((state) =>
          updatePaddingPreviewInteraction(state, { type: 'focus-enter' }),
        )
      }
      onFocusOut={(event) => {
        const current = event.currentTarget;
        const next = event.relatedTarget;
        const stillWithin =
          current instanceof Element && next instanceof Node && current.contains(next);
        setInteraction((state) =>
          updatePaddingPreviewInteraction(state, { type: 'focus-leave', stillWithin }),
        );
        if (event.target instanceof HTMLInputElement) {
          normalize(event.target.getAttribute('data-field') as PaddingField, event.target);
        }
      }}
    >
      <div class={s.headingRow}>
        <h2 id="padding-heading" class={s.heading}>Padding</h2>
        <label class={s.modeField}>
          <span>Mode</span>
          <select
            aria-label="Padding editing mode"
            disabled={!enabled()}
            value={mode()}
            onChange={(event) => changeMode(event.currentTarget.value as PaddingMode)}
          >
            {(Object.keys(PADDING_MODE_LABELS) as PaddingMode[]).map((value) => (
              <option value={value}>{PADDING_MODE_LABELS[value]}</option>
            ))}
          </select>
        </label>
      </div>
      <div class={s.grid}>
        {paddingFields(mode()).map((item) => (
          <label class={s.field}>
            <span>{item.label}</span>
            <input
              type="number"
              min="0"
              step="any"
              data-field={item.key}
              aria-label={`Padding ${item.label}`}
              disabled={!enabled()}
              value={shown(item.key)}
              placeholder="Mixed"
              onInput={(event) => send(item.key, event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                  event.preventDefault();
                  const next = editor.step(
                    item.key,
                    confirmed(item.key),
                    event.key === 'ArrowUp' ? 1 : -1,
                  );
                  if (next !== undefined) send(item.key, String(next));
                } else if (event.key === 'Enter') {
                  event.preventDefault();
                  normalize(item.key, event.currentTarget);
                  event.currentTarget.blur();
                }
              }}
            />
          </label>
        ))}
      </div>
    </section>
  );
}
