/**
 * W4 (dsh-workbench): optional consumption of Workbench's public
 * `workbenchActions` service. Covers both units in
 * src/client/workbench-actions.ts:
 *  - `registerWorkbenchActions` (pure: registration, run() dispatch,
 *    label() text, protocol-mismatch fail-closed, dispose/idempotence);
 *  - `attachWorkbenchActions` (the thin Cordis `ctx.inject` wiring: absent
 *    service is a true no-op, present service registers, teardown
 *    propagates).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSidebarStore } from '../src/client/state.ts'
import { attachLocale } from '../src/client/locales.ts'
import {
  attachWorkbenchActions,
  registerWorkbenchActions,
  type WorkbenchActionDef,
  type WorkbenchActionsService,
} from '../src/client/workbench-actions.ts'
import type { Context } from '../src/context-types.ts'

// SidebarStore.reduce() persists through window.setTimeout on every state
// change; stub the browser globals exactly like tests/state.spec.ts does
// (a fake setTimeout that returns a handle without invoking the callback
// means the localStorage write never actually fires, so no localStorage
// stub is needed either).
beforeEach(() => {
  const g = globalThis as Record<string, unknown>
  g.window = { clearTimeout: () => {}, setTimeout: () => 0, innerWidth: 1024, innerHeight: 800 }
  // Pin the locale so label() text assertions are deterministic regardless
  // of the host's navigator.language (tests/locales.spec.ts's own pattern).
  attachLocale({ getSnapshot: () => ({ active: 'en' }) })
})
afterEach(() => {
  const g = globalThis as Record<string, unknown>
  delete g.window
  attachLocale(undefined)
})

/** A fake workbenchActions service: records registered defs and hands back per-id dispose spies. */
function fakeActionsService(protocol = 1): WorkbenchActionsService & {
  defs: Map<string, WorkbenchActionDef>
  disposeSpies: Map<string, ReturnType<typeof vi.fn>>
} {
  const defs = new Map<string, WorkbenchActionDef>()
  const disposeSpies = new Map<string, ReturnType<typeof vi.fn>>()
  return {
    protocol,
    defs,
    disposeSpies,
    register(def: WorkbenchActionDef) {
      if (defs.has(def.id)) throw new Error(`duplicate id ${def.id}`)
      defs.set(def.id, def)
      const dispose = vi.fn(() => { defs.delete(def.id) })
      disposeSpies.set(def.id, dispose)
      return dispose
    },
  }
}

describe('registerWorkbenchActions (resolved protocol-1 service, pure)', () => {
  it('registers both toggle actions with the correct, namespaced ids', () => {
    const store = createSidebarStore()
    store.setSession('s1')
    const service = fakeActionsService()
    registerWorkbenchActions(service, store)
    expect([...service.defs.keys()].sort()).toEqual([
      'better-sidebar.toggle-bottom-panel',
      'better-sidebar.toggle-panel',
    ])
    // provider is left unset: ACTIONS_API.md defaults it to the id's own
    // first dot-segment ('better-sidebar'), so this plugin never restates it.
    expect(service.defs.get('better-sidebar.toggle-panel')!.provider).toBeUndefined()
    // No isEnabled precondition: the fork's own toggle-cluster buttons have
    // none either (state.ts's togglePanel/toggleBottomPanel reducers are
    // unconditional), so the field is omitted rather than hardcoded to true.
    expect(service.defs.get('better-sidebar.toggle-panel')!.isEnabled).toBeUndefined()
    expect(service.defs.get('better-sidebar.toggle-bottom-panel')!.isEnabled).toBeUndefined()
  })

  it('run() dispatches through the store\'s OWN togglePanel/toggleBottomPanel reducers (no new store entry point)', () => {
    const store = createSidebarStore()
    store.setSession('s1')
    const service = fakeActionsService()
    registerWorkbenchActions(service, store)

    // A brand-new session seeds collapsed by default (SIDEBAR_PREFS_DEFAULTS
    // .openByDefault === false, prefs-shared.ts) — bottomOpen always starts
    // false regardless of prefs.
    const seeded = store.getSnapshot().state!
    expect(seeded.panelOpen).toBe(false)
    expect(seeded.bottomOpen).toBe(false)

    service.defs.get('better-sidebar.toggle-panel')!.run()
    expect(store.getSnapshot().state!.panelOpen).toBe(true)
    expect(store.getSnapshot().state!.bottomOpen).toBe(false)

    service.defs.get('better-sidebar.toggle-bottom-panel')!.run()
    expect(store.getSnapshot().state!.panelOpen).toBe(true)
    expect(store.getSnapshot().state!.bottomOpen).toBe(true)
  })

  it('label() mirrors the toggle-cluster button\'s own tooltip text for the live state', () => {
    const store = createSidebarStore()
    store.setSession('s1')
    const service = fakeActionsService()
    registerWorkbenchActions(service, store)

    // A brand-new session seeds collapsed (see the run() test above).
    expect(service.defs.get('better-sidebar.toggle-panel')!.label()).toBe('Expand sidebar')
    expect(service.defs.get('better-sidebar.toggle-bottom-panel')!.label()).toBe('Expand bottom panel')

    service.defs.get('better-sidebar.toggle-panel')!.run()
    service.defs.get('better-sidebar.toggle-bottom-panel')!.run()

    expect(service.defs.get('better-sidebar.toggle-panel')!.label()).toBe('Collapse sidebar')
    expect(service.defs.get('better-sidebar.toggle-bottom-panel')!.label()).toBe('Collapse bottom panel')
  })

  it('with no active session, run() is a safe no-op (SidebarStore.reduce()\'s own no-session guard, not a new one)', () => {
    const store = createSidebarStore() // no setSession(): no active session
    const service = fakeActionsService()
    registerWorkbenchActions(service, store)
    expect(() => service.defs.get('better-sidebar.toggle-panel')!.run()).not.toThrow()
    expect(store.getSnapshot().state).toBeUndefined()
  })

  it('protocol mismatch is treated as absent: register() is never called, and exactly one console.warn note fires', () => {
    const store = createSidebarStore()
    const service = fakeActionsService(2)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const dispose = registerWorkbenchActions(service, store)
    expect(service.defs.size).toBe(0)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/protocol mismatch/)
    expect(() => dispose()).not.toThrow() // the returned disposer is a harmless no-op
    warn.mockRestore()
  })

  it('dispose() calls both underlying disposers exactly once each, and is idempotent on repeat calls', () => {
    const store = createSidebarStore()
    store.setSession('s1')
    const service = fakeActionsService()
    const dispose = registerWorkbenchActions(service, store)
    const toggleDispose = service.disposeSpies.get('better-sidebar.toggle-panel')!
    const bottomDispose = service.disposeSpies.get('better-sidebar.toggle-bottom-panel')!

    dispose()
    expect(toggleDispose).toHaveBeenCalledTimes(1)
    expect(bottomDispose).toHaveBeenCalledTimes(1)

    dispose()
    dispose()
    expect(toggleDispose).toHaveBeenCalledTimes(1)
    expect(bottomDispose).toHaveBeenCalledTimes(1)
  })

  it('when the second register() throws, the first registration is disposed before the error propagates (no leaked registration)', () => {
    const store = createSidebarStore()
    store.setSession('s1')
    const service = fakeActionsService()
    // Pre-occupy the SECOND id this plugin registers, reproducing
    // ACTIONS_API.md's documented "id already has a live registration"
    // throw — a real, reachable failure mode, not a synthetic one.
    service.register({ id: 'better-sidebar.toggle-bottom-panel', label: () => '', run: () => {} })

    expect(() => registerWorkbenchActions(service, store)).toThrow(/already registered|duplicate/)

    const firstDispose = service.disposeSpies.get('better-sidebar.toggle-panel')!
    expect(firstDispose).toHaveBeenCalledTimes(1)
    // The pre-occupying registration (not ours) is the only one left live.
    expect([...service.defs.keys()]).toEqual(['better-sidebar.toggle-bottom-panel'])
  })
})

describe('attachWorkbenchActions (Cordis ctx.inject wiring)', () => {
  it('absent service: real Cordis semantics never invoke the ctx.inject callback while the dependency is unresolved — nothing registers, nothing throws', () => {
    // ctx.inject's own contract (@deepseek-ai/cordis) only calls the
    // callback once the named service actually resolves; a plain vi.fn()
    // with no implementation accurately models "dependency never resolved".
    const inject = vi.fn()
    const ctx = { inject } as unknown as Context
    const store = createSidebarStore()
    expect(() => attachWorkbenchActions(ctx, store)).not.toThrow()
    expect(inject).toHaveBeenCalledTimes(1)
    expect(inject).toHaveBeenCalledWith(['workbenchActions'], expect.any(Function))
  })

  it('present service (protocol 1): the ctx.inject callback registers both actions through ctx.get(\'workbenchActions\')', () => {
    const store = createSidebarStore()
    store.setSession('s1')
    const service = fakeActionsService()
    let capturedCleanup: (() => void) | undefined
    const ctx = {
      inject: (deps: readonly string[], cb: (c: { get: (name: string) => unknown }) => (() => void) | undefined) => {
        expect(deps).toEqual(['workbenchActions'])
        capturedCleanup = cb({ get: (name) => (name === 'workbenchActions' ? service : undefined) })
      },
    } as unknown as Context
    attachWorkbenchActions(ctx, store)
    expect([...service.defs.keys()].sort()).toEqual([
      'better-sidebar.toggle-bottom-panel',
      'better-sidebar.toggle-panel',
    ])
    expect(capturedCleanup).toBeTypeOf('function')
  })

  it('dispose on teardown: the cleanup the ctx.inject callback returns tears down both registrations (this is what Cordis calls when Workbench unloads, or this plugin does)', () => {
    const store = createSidebarStore()
    store.setSession('s1')
    const service = fakeActionsService()
    let capturedCleanup: (() => void) | undefined
    const ctx = {
      inject: (_deps: readonly string[], cb: (c: { get: (name: string) => unknown }) => (() => void) | undefined) => {
        capturedCleanup = cb({ get: () => service })
      },
    } as unknown as Context
    attachWorkbenchActions(ctx, store)
    const toggleDispose = service.disposeSpies.get('better-sidebar.toggle-panel')!
    const bottomDispose = service.disposeSpies.get('better-sidebar.toggle-bottom-panel')!

    capturedCleanup!()
    expect(toggleDispose).toHaveBeenCalledTimes(1)
    expect(bottomDispose).toHaveBeenCalledTimes(1)
  })

  it('protocol mismatch reached through the full wiring: nothing registers, and the callback still returns a safe cleanup', () => {
    const store = createSidebarStore()
    const service = fakeActionsService(2)
    let capturedCleanup: (() => void) | undefined
    const ctx = {
      inject: (_deps: readonly string[], cb: (c: { get: (name: string) => unknown }) => (() => void) | undefined) => {
        capturedCleanup = cb({ get: () => service })
      },
    } as unknown as Context
    attachWorkbenchActions(ctx, store)
    expect(service.defs.size).toBe(0)
    expect(() => capturedCleanup?.()).not.toThrow()
  })

  it('a malformed/unrelated value under the same name (no register function) is treated as absent, not a crash', () => {
    const store = createSidebarStore()
    let capturedCleanup: (() => void) | undefined
    const ctx = {
      inject: (_deps: readonly string[], cb: (c: { get: (name: string) => unknown }) => (() => void) | undefined) => {
        capturedCleanup = cb({ get: () => ({ protocol: 1 }) }) // no register()
      },
    } as unknown as Context
    expect(() => attachWorkbenchActions(ctx, store)).not.toThrow()
    expect(capturedCleanup).toBeUndefined()
  })
})
