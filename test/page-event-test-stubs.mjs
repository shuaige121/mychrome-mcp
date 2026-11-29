// Old VM fixtures exercise ordinary task/input behavior. The P44 side-channel
// effects are inert here; page-event-* tests execute their production bodies.
// Queue admission is deliberately NOT stubbed: extract enterOrdinaryQueue.
const no = () => {};
// SCREEN1: the display-off hooks as production runs them with the mode unarmed (src/index.js DISPLAY_OFF null): every one
// a no-op. test/display-off.test.mjs executes their production bodies.
export const displayOffStubs = Object.freeze({
  DISPLAY_OFF: null, displayOffMode: () => null, displayOffTurn: (_turn, run) => run(),
  displayOffWake: async () => {}, displayOffCleanup: async () => 'off',
});
export const pageEventStubs = Object.freeze({ ...displayOffStubs,
  beginPageEventTask: no, ensurePageEventTask: no, pinPageEventTarget: no,
  clearPageEventTask: no, preemptPageEvents: no, resumePageObservation: no,
  pageEventControl: no, interruptPagePromptTask: no, publishPageEventStatus: no, pageEventAckContext: () => ({}),
  PAGE_DELIVERY: { nextToolTail: () => null }, pagePromptAuto: null, PAGE_EVENT_SUSPENDED: false,
});
