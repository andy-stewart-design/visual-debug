import type { PaddingField } from './padding-group';
import { adjustPaddingValue } from './style-edit';

export type PaddingDraft = { field: PaddingField; text: string };

export function createPaddingDraft(publish: (draft: PaddingDraft | undefined) => void) {
  // Solid stages signal writes. Keep event handling synchronous so consecutive
  // keys can step from the last request even before the input rerenders.
  let draft: PaddingDraft | undefined;
  return {
    write(field: PaddingField, text: string) {
      publish(draft = { field, text });
    },
    step(field: PaddingField, readback: string, direction: -1 | 1) {
      return adjustPaddingValue(draft?.field === field ? draft.text : readback, direction);
    },
    clear(field?: PaddingField) {
      if (field !== undefined && draft?.field !== field) return;
      publish(draft = undefined);
    },
  };
}
