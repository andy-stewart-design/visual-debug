import type { Picker } from './picking';
import type { SelectionController } from './selection';

export type FrameScheduler = Readonly<{
  request: (callback: () => void) => number;
  cancel: (handle: number) => void;
}>;

type ResizeObserverLike = Readonly<{
  observe: (target: Element, options: ResizeObserverOptions) => void;
  unobserve: (target: Element) => void;
  disconnect: () => void;
}>;

type MutationRecordLike = Readonly<{
  target: Node;
  addedNodes: NodeList;
  removedNodes: NodeList;
  type: string;
}>;

type MutationObserverLike = Readonly<{
  observe: (target: Node, options: MutationObserverInit) => void;
  disconnect: () => void;
}>;

export type TrackingController = Readonly<{
  invalidate: () => void;
  dispose: () => void;
}>;

export type TrackingOptions = Readonly<{
  selection: Pick<SelectionController, 'getTargets' | 'subscribeTargets' | 'refresh'>;
  picker: Pick<Picker, 'hasPointer' | 'refreshPointer'>;
  isMeasuring: () => boolean;
  isOwnElement: (element: Element) => boolean;
  isUiConnected: () => boolean;
  onUiDisconnected: () => void;
  scheduler?: FrameScheduler;
  windowTarget?: EventTarget;
  documentTarget?: EventTarget & { readonly visibilityState?: string; hasFocus?: () => boolean };
  documentRoot?: Node;
  createResizeObserver?: (callback: (entries: readonly Pick<ResizeObserverEntry, 'target'>[]) => void) => ResizeObserverLike;
  createMutationObserver?: (callback: (records: readonly MutationRecordLike[]) => void) => MutationObserverLike;
}>;

const defaultScheduler: FrameScheduler = {
  request: (callback) => window.requestAnimationFrame(callback),
  cancel: (handle) => window.cancelAnimationFrame(handle),
};

function isElementNode(node: Node): node is Element {
  return node.nodeType === 1;
}

function listContainsOnlyOwned(nodes: NodeList, isOwnElement: (element: Element) => boolean): boolean {
  for (const node of Array.from(nodes)) {
    if (!isElementNode(node) || !isOwnElement(node)) return false;
  }
  return true;
}

function hasPageMutation(
  record: MutationRecordLike,
  isOwnElement: (element: Element) => boolean,
): boolean {
  if (isElementNode(record.target) && isOwnElement(record.target)) return false;
  if (
    record.addedNodes.length > 0 &&
    !listContainsOnlyOwned(record.addedNodes, isOwnElement)
  ) {
    return true;
  }
  if (
    record.removedNodes.length > 0 &&
    !listContainsOnlyOwned(record.removedNodes, isOwnElement)
  ) {
    return true;
  }

  // Attribute and character-data records have no child list to inspect. The
  // target check above is enough to ignore records originating in our UI.
  return record.type === 'attributes' || record.type === 'characterData';
}

function createTargetObserver(
  selection: Pick<SelectionController, 'getTargets'>,
  observer: ResizeObserverLike,
): { sync: (includeHover: boolean) => void; disconnect: () => void } {
  let observed = new Set<Element>();
  let disconnected = false;

  const sync = (includeHover: boolean) => {
    if (disconnected) return;
    const targets = selection.getTargets();
    const next = new Set<Element>();
    for (const target of [targets.anchor, includeHover ? targets.hover : undefined]) {
      if (target && target.isConnected) next.add(target);
    }

    for (const target of observed) {
      if (!next.has(target)) observer.unobserve(target);
    }
    for (const target of next) {
      if (!observed.has(target)) observer.observe(target, { box: 'border-box' });
    }
    observed = next;
  };

  return {
    sync,
    disconnect() {
      if (disconnected) return;
      disconnected = true;
      for (const target of observed) observer.unobserve(target);
      observed.clear();
    },
  };
}

/**
 * Keeps page geometry event-driven while quiet and samples only the active
 * Option-held pair. All inputs are injected so scheduling/disposal can be
 * tested without a DOM or browser harness.
 */
export function createTrackingController(options: TrackingOptions): TrackingController {
  const scheduler = options.scheduler ?? defaultScheduler;
  const windowTarget = options.windowTarget ?? window;
  const documentTarget = options.documentTarget ?? document;
  const documentRoot = options.documentRoot ?? document.documentElement ?? document;
  const isVisible = () => documentTarget.visibilityState === undefined || documentTarget.visibilityState === 'visible';

  let disposed = false;
  let focused = documentTarget.hasFocus?.() ?? true;
  let frame: number | undefined;
  let resizeObserver: ResizeObserverLike | undefined;
  let mutationObserver: MutationObserverLike | undefined;
  let targetObserver: ReturnType<typeof createTargetObserver> | undefined;
  let unsubscribeTargets: (() => void) | undefined;

  const active = () => focused && isVisible();
  const cancelFrame = () => {
    if (frame === undefined) return;
    scheduler.cancel(frame);
    frame = undefined;
  };

  const syncObservers = () => targetObserver?.sync(focused);

  const handleDisconnectedUi = () => {
    if (disposed) return false;
    try {
      options.onUiDisconnected();
    } finally {
      // The session callback owns the complete teardown, but dispose here too
      // so a callback that runs during startup cannot leave this controller
      // active before its caller has assigned the returned reference.
      dispose();
    }
    return false;
  };

  const checkUiConnected = () =>
    !disposed && (options.isUiConnected() || handleDisconnectedUi());

  const canRefresh = () => isVisible() && (focused || Boolean(options.selection.getTargets().anchor));

  const schedule = () => {
    if (!checkUiConnected() || !canRefresh() || frame !== undefined) return;
    frame = scheduler.request(() => {
      frame = undefined;
      if (!checkUiConnected() || !canRefresh()) return;

      // Re-hit-test first: a stationary pointer can now be over a different
      // element after its old target moved, transformed, or was removed.
      // While blurred, refresh only selection geometry, not the stale pointer.
      if (focused) options.picker.refreshPointer();
      options.selection.refresh();
      syncObservers();

      if (
        checkUiConnected() &&
        active() &&
        options.isMeasuring() &&
        options.picker.hasPointer() &&
        Boolean(options.selection.getTargets().anchor)
      ) {
        schedule();
      }
    });
  };

  const disconnectObservers = () => {
    targetObserver?.disconnect();
    targetObserver = undefined;
    resizeObserver?.disconnect();
    resizeObserver = undefined;
    disconnectMutationObserver();
  };

  const disconnectMutationObserver = () => {
    mutationObserver?.disconnect();
    mutationObserver = undefined;
  };

  const pause = () => {
    cancelFrame();
    disconnectObservers();
  };

  const resume = () => {
    setupObservers();
    syncObservers();
    schedule();
  };

  const onVisibilityChange = () => {
    if (!isVisible()) {
      pause();
    } else {
      resume();
    }
  };
  const onWindowBlur = () => {
    focused = false;
    cancelFrame();
    disconnectMutationObserver();
    syncObservers();
  };
  const onWindowFocus = () => {
    focused = true;
    resume();
  };

  const setupObservers = () => {
    if (!checkUiConnected() || !isVisible()) return;

    try {
      if (!resizeObserver) {
        resizeObserver = (options.createResizeObserver ?? ((callback) =>
          new ResizeObserver(callback)))((entries) => {
          const { anchor } = options.selection.getTargets();
          if (focused || (anchor && entries.some((entry) => entry.target === anchor))) schedule();
        });
        targetObserver = createTargetObserver(options.selection, resizeObserver);
      }

      if (focused && !mutationObserver) {
        mutationObserver = (options.createMutationObserver ?? ((callback) =>
          new MutationObserver(callback as MutationCallback)))((records) => {
          // Check connection before filtering extension-owned records: removing
          // the Shadow host itself is an owned mutation, but it must end the session.
          if (!active() || !checkUiConnected()) return;
          if (records.some((record) => hasPageMutation(record, options.isOwnElement))) schedule();
        });
        mutationObserver.observe(documentRoot, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
      }
    } catch (error) {
      disconnectObservers();
      throw error;
    }
  };

  const listeners: Array<[EventTarget, string, EventListener, boolean]> = [
    [windowTarget, 'scroll', schedule, true],
    [windowTarget, 'resize', schedule, true],
    [windowTarget, 'blur', onWindowBlur, false],
    [windowTarget, 'focus', onWindowFocus, false],
    [documentTarget, 'visibilitychange', onVisibilityChange, true],
  ];

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const [target, type, listener, capture] of listeners) {
      target.removeEventListener(type, listener, capture);
    }
    cancelFrame();
    unsubscribeTargets?.();
    unsubscribeTargets = undefined;
    disconnectObservers();
  };

  try {
    for (const [target, type, listener, capture] of listeners) {
      target.addEventListener(type, listener, capture);
    }
    setupObservers();
    if (!disposed) {
      syncObservers();
      unsubscribeTargets = options.selection.subscribeTargets(() => {
        // Keep observing the current anchor even when losing the selection
        // means there is no blurred refresh frame to reconcile the targets.
        if (!focused) syncObservers();
        schedule();
      });
    }
  } catch (error) {
    dispose();
    throw error;
  }

  return {
    invalidate: schedule,
    dispose,
  };
}
