/**
 * Optional consumer of `@wanyexin1998/dsh-workbench`'s public
 * `workbenchActions` Cordis service (protocol 1 — see that repo's
 * docs/ACTIONS_API.md). Workbench is a sibling client plugin, not a
 * dependency of this package: no `dependencies` / `peerDependencies` entry
 * for it anywhere, so its real published types never reach this program.
 * The service face below is a LOCAL structural mirror of its documented
 * contract instead — read it with `ctx.get('workbenchActions')` (typed
 * `any` by Cordis for any name outside this program's own declared Context
 * surface) and narrow it by hand, exactly the way
 * `dsh-workbench-panel-compat`'s client half reads ITS optional
 * `betterSidebar` dependency (`providerCtx.get('betterSidebar')` +
 * `betterSidebarAdapter()`) rather than a typed `ctx.betterSidebar` — see
 * {@link asWorkbenchActions} below, which plays the same role as that
 * package's `betterSidebarAdapter`.
 *
 * Registers two chord-bindable actions that reuse the sidebar's own
 * existing toggle path — `SidebarStore.reduce(togglePanel)` /
 * `reduce(toggleBottomPanel)`, the exact dispatch the toggle-cluster
 * buttons already call (Sidebar.tsx). No new store entry point.
 *
 * Fail-soft by design: absent service → nothing registers, nothing throws,
 * nothing logs (byte-identical to a build without this file). Present but
 * `protocol !== 1` → treated as absent (fail closed) with a single
 * warnOnce-style console note, since that case means a real version skew
 * worth surfacing once rather than staying silent forever.
 */
import type { Context } from '../context-types.ts'
import { toggleBottomPanel, togglePanel, type SidebarStore } from './state.ts'
import { t } from './locales.ts'

/** One action Workbench's Settings → Shortcuts page can bind a chord to. */
export interface WorkbenchActionDef {
  id: string
  label: () => string
  run: () => void
  isEnabled?: () => boolean
  provider?: string
}

/**
 * Structural mirror of Workbench's `workbenchActions` service (protocol 1).
 * `protocol` is typed `number`, not the literal `1`: this value is cast
 * from an unverified `unknown` ({@link asWorkbenchActions}), so narrowing
 * it to `1` at the type level would make `registerWorkbenchActions`'s
 * `actions.protocol !== SUPPORTED_PROTOCOL` runtime check look statically
 * always-false (dead code) even though catching a real mismatch is exactly
 * its job.
 */
export interface WorkbenchActionsService {
  readonly protocol: number
  register(def: WorkbenchActionDef): () => void
}

const SUPPORTED_PROTOCOL = 1

// Module-scoped: the note is genuinely "once ever per page load", not once
// per plugin (re)activation — repeating it on every HMR cycle or every time
// Workbench's fiber happens to restart would just be noise for a fact that
// does not change within one running page.
let warnedProtocolMismatch = false

function warnProtocolMismatchOnce(providerProtocol: unknown): void {
  if (warnedProtocolMismatch) return
  warnedProtocolMismatch = true
  console.warn(
    `[dsh-better-sidebar] workbenchActions protocol mismatch (expected ${SUPPORTED_PROTOCOL}, got ${String(providerProtocol)}) — treating the service as absent`,
  )
}

/**
 * Narrow an unknown Cordis service value to "shaped like a
 * `workbenchActions` service" — mirrors `dsh-workbench-panel-compat`'s
 * `betterSidebarAdapter(value: unknown)` in intent (a structural check,
 * never a DOM/private-store reach) but deliberately does NOT compare
 * `protocol` against {@link SUPPORTED_PROTOCOL}: that comparison, and its
 * required warnOnce note, belongs to {@link registerWorkbenchActions} alone
 * (the single place that both makes and tests that decision), so this
 * helper only rules out "not even the right kind of value" (Cordis handing
 * back something with no `register` method at all — e.g. a name collision).
 */
function asWorkbenchActions(value: unknown): WorkbenchActionsService | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const protocol = (value as Partial<WorkbenchActionsService>).protocol
  const register = (value as Partial<WorkbenchActionsService>).register
  if (typeof protocol !== 'number' || typeof register !== 'function') return undefined
  return value as WorkbenchActionsService
}

/**
 * Register `better-sidebar.toggle-panel` / `better-sidebar.toggle-bottom-panel`
 * against an already-resolved `workbenchActions` service, and return the
 * combined disposer. Protocol mismatch registers nothing and returns a
 * harmless no-op disposer instead (fail closed, never throws).
 *
 * Pure of any Cordis wiring — takes the resolved service directly — so this
 * is the unit under test for the registration/dispatch/dispose behavior;
 * {@link attachWorkbenchActions} below is the (thin, Cordis-only) part that
 * discovers whether the service is present at all.
 */
export function registerWorkbenchActions(actions: WorkbenchActionsService, store: SidebarStore): () => void {
  if (actions.protocol !== SUPPORTED_PROTOCOL) {
    warnProtocolMismatchOnce(actions.protocol)
    return () => {}
  }
  // If the second register() throws (ACTIONS_API.md's register() throw
  // list includes "id already has a live registration" — a real, reachable
  // case, not hypothetical), the first registration must not leak: dispose
  // it before re-throwing. Cordis's own fiber wraps this whole ctx.inject
  // callback in a try/catch that swallows and logs an uncaught throw (see
  // attachWorkbenchActions's header — confirmed against the shipped
  // lib/index.js execute() path), so without this, a leaked first
  // registration would sit live in Workbench's action registry forever
  // with no way for this plugin to reach it again and dispose it.
  let disposeToggle: (() => void) | undefined
  let disposeBottomToggle: (() => void) | undefined
  try {
    disposeToggle = actions.register({
      id: 'better-sidebar.toggle-panel',
      // Mirrors the toggle-cluster button's own tooltip label exactly
      // (Sidebar.tsx: `state.panelOpen ? t('collapse') : t('expand')`).
      label: () => (store.getSnapshot().state?.panelOpen === true ? t('collapse') : t('expand')),
      run: () => { store.reduce(togglePanel) },
    })
    disposeBottomToggle = actions.register({
      id: 'better-sidebar.toggle-bottom-panel',
      label: () => (store.getSnapshot().state?.bottomOpen === true ? t('collapseBottomPanel') : t('expandBottomPanel')),
      run: () => { store.reduce(toggleBottomPanel) },
    })
  } catch (error) {
    disposeToggle?.()
    throw error
  }
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    disposeToggle?.()
    disposeBottomToggle?.()
  }
}

/**
 * Wire {@link registerWorkbenchActions} into the plugin's Cordis context.
 * `ctx.inject(['workbenchActions'], ...)` is the ecosystem's own idiom for
 * an optional cross-plugin dependency (this is exactly the pattern
 * `dsh-workbench-panel-compat`'s client half uses for ITS optional
 * `betterSidebar` dependency, and the one Workbench's own
 * docs/ACTIONS_API.md "Absent service" section documents for consumers of
 * this exact service — this fork's own host half already relies on the
 * same primitive for its optional `settings` dependency, src/index.ts:687.
 *
 * `ctx.inject`'s own d.ts spells out the mechanism this relies on: "the
 * callback is unloaded and re-run whenever a required service changes"
 * (@deepseek-ai/cordis lib/types/registry.d.ts, the `inject` doc comment) —
 * so this callback activates lazily the moment `workbenchActions` actually
 * resolves (Workbench loading before OR after this plugin both work), and
 * deactivates (running whatever it returned) both when Workbench unloads
 * and when this plugin's own context tears down. Confirmed against the
 * shipped implementation too (lib/index.js): a plugin/inject callback's
 * function return value is fed straight into that fiber's own
 * `runner.collect(effect)` — the exact same "setup return = teardown"
 * contract `ctx.effect(setup)` uses — which is why returning
 * `registerWorkbenchActions`'s disposer here is enough; nothing here needs
 * to touch `ctx.inject`'s OWN return value (a `Fiber`, not a disposer
 * function — see the d.ts signature), matching both precedents above,
 * neither of which uses it either.
 */
export function attachWorkbenchActions(ctx: Context, store: SidebarStore): void {
  ctx.inject(['workbenchActions'], (workbenchCtx) => {
    const actions = asWorkbenchActions(workbenchCtx.get('workbenchActions'))
    if (actions === undefined) return
    return registerWorkbenchActions(actions, store)
  })
}
