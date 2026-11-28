import { StrictMode, useState } from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { create } from 'zustand';
import { querystring, createMap } from './middleware.js';
import type { QueryStringMap, QueryStringOptions } from './middleware.js';
import { marked } from './format/marked.js';
import { json } from './format/json.js';
import { plain } from './format/plain.js';
import {
  createNavStore,
  follow,
  settle,
  subscribe,
  url,
} from './browser-test-helpers.js';

// Clean up URL before each test.
// The 150ms delay lets the writes previous stores owe 100ms after a navigation drain
// so they don't corrupt the next test's URL.
beforeEach(async () => {
  await new Promise(r => setTimeout(r, 150));
  window.history.replaceState({}, '', window.location.pathname);
});

describe('parameters without a value', () => {
  it('should keep a parameter without a value in its place', () => {
    window.history.replaceState(
      {},
      '',
      `?closed&state=${marked.stringify({ sort: 'name' })}`,
    );
    const useStore = create<{ sort: string }>()(
      querystring(() => ({ sort: '' }), { key: 'state', format: marked }),
    );

    useStore.setState({ sort: 'date' });

    expect(window.location.search).toBe(
      `?closed&state=${marked.stringify({ sort: 'date' })}`,
    );
  });

  it('should ignore a parameter without a value on read, and keep it on write', () => {
    window.history.replaceState({}, '', '/?closed&count=:5');
    const useStore = createNavStore();
    expect(useStore.getState()).not.toHaveProperty('closed');

    useStore.setState({ count: 6 });

    expect(window.location.search).toBe('?closed&count=:6');
  });
});

describe('parameters of other code', () => {
  it('should keep the place of a parameter the store rewrites', () => {
    window.history.replaceState({}, '', '/?a=1&count=:5&b=2');
    const useStore = createNavStore();

    useStore.setState({ count: 6 });

    expect(window.location.search).toBe('?a=1&count=:6&b=2');
  });
});

describe("a parameter the format can't read", () => {
  it('marked: ?count=:5&utm_content=50%off&next=./sale/50%off keeps every param', () => {
    window.history.replaceState(
      {},
      '',
      '?count=:5&utm_content=50%off&next=./sale/50%off',
    );
    const useStore = create<{ count: number }>()(
      querystring(() => ({ count: 0 }), { key: false, format: marked }),
    );
    expect(useStore.getState()).toEqual({
      count: 5,
      utm_content: '50%off',
      next: './sale/50%off',
    });
  });

  it('plain: ?count=5&a=1&a.b=2 keeps a=1', () => {
    window.history.replaceState({}, '', '?count=5&a=1&a.b=2');
    const useStore = create<{ count: number }>()(
      querystring(() => ({ count: 0 }), { key: false, format: plain }),
    );
    expect(useStore.getState()).toEqual({ count: 5, a: 1 });
  });

  it('plain: ?count=5&gr%c3%b6%c3%9fe=L keeps L across reloads until it changes', () => {
    window.history.replaceState({}, '', '?count=5&gr%c3%b6%c3%9fe=L');
    const createUseStore = () =>
      create<{ count: number; größe: string }>()(
        querystring(() => ({ count: 0, größe: '' }), {
          key: false,
          format: plain,
        }),
      );
    const first = createUseStore();
    expect(first.getState()).toEqual({ count: 5, größe: 'L' });
    first.setState({ count: 6 });
    const second = createUseStore();
    expect(second.getState()).toEqual({ count: 6, größe: 'L' });
    second.setState({ größe: 'XL' });
    expect(createUseStore().getState()).toEqual({ count: 6, größe: 'XL' });
  });

  it.each([
    ['json', '?count=5&q=%22100%%22', false],
    ['json', '?state=%7B%22count%22:5,%22q%22:%22100%%22%7D', 'state'],
  ] as const)('%s: %s decodes the valid escapes', (_, search, key) => {
    window.history.replaceState({}, '', search);
    const useStore = create<{ count: number; q: string }>()(
      querystring(() => ({ count: 0, q: '' }), { key, format: json }),
    );
    expect(useStore.getState()).toEqual({ count: 5, q: '100%' });
  });

  it.each([false, 'state'] as const)(
    'json (key: %s): a & in a value survives a write and a reread',
    key => {
      window.history.replaceState({}, '', '/');
      const createUseStore = () =>
        create<{ count: number; q: string }>()(
          querystring(() => ({ count: 0, q: '' }), { key, format: json }),
        );
      createUseStore().setState({ count: 5, q: 'a&b' });
      expect(createUseStore().getState()).toEqual({ count: 5, q: 'a&b' });
    },
  );

  it.each([false, 'state'] as const)(
    'plain (key: %s): selected.42 under selected: {} survives a write and a reread',
    key => {
      window.history.replaceState({}, '', '/');
      const createUseStore = () =>
        create<{ count: number; selected: Record<string, boolean> }>()(
          querystring(() => ({ count: 0, selected: {} }), {
            key,
            format: plain,
          }),
        );
      createUseStore().setState({ count: 5, selected: { 42: true } });
      expect(createUseStore().getState()).toEqual({
        count: 5,
        selected: { 42: true },
      });
    },
  );
});

describe('React Strict Mode', () => {
  it('should keep the state in the URL after a pathname change', async () => {
    const createStore = () =>
      create<{ step: number }>()(querystring(() => ({ step: 0 })));
    let store!: ReturnType<typeof createStore>;

    function Provider() {
      const [useStore] = useState(createStore);
      useStore(state => state.step);
      store = useStore;
      return null;
    }

    await render(
      <StrictMode>
        <Provider />
      </StrictMode>,
    );
    store.setState({ step: 5 });
    window.history.pushState({}, '', '/strict-mode');
    // The URL is rewritten 100ms after a pathname change.
    await new Promise(r => setTimeout(r, 200));

    expect(new URLSearchParams(window.location.search).get('step')).toBe(':5');
  });
});

// =============================================================================
// MAP OPTION - Bidirectional mapping between store state and URL state
// =============================================================================

describe('map option', () => {
  // Simulates a store keyed by dynamic ID where the URL should only
  // reflect the "active" entry based on the pathname.
  interface MultiPageStore {
    itemsById: Record<string, { tags: string[] }>;
    settingsById: Record<string, string>;
    setTags: (id: string, tags: string[]) => void;
    setSetting: (id: string, value: string) => void;
  }

  function getIdFromPathname(pathname: string): string {
    const match = pathname.match(/\/view\/([^/?]+)/);
    return match ? match[1] : 'default';
  }

  function createMappedStore() {
    return create<MultiPageStore>()(
      querystring(
        set => ({
          itemsById: {},
          settingsById: {},
          setTags: (id, tags) =>
            set(state => ({
              itemsById: {
                ...state.itemsById,
                [id]: { tags },
              },
            })),
          setSetting: (id, value) =>
            set(state => ({
              settingsById: {
                ...state.settingsById,
                [id]: value,
              },
            })),
        }),
        {
          key: 'state',
          select: pathname => ({
            itemsById: pathname.startsWith('/view/'),
            settingsById: pathname.startsWith('/view/'),
          }),
          map: createMap({
            to: (state: MultiPageStore, pathname) => {
              const id = getIdFromPathname(pathname);
              return {
                tags: state.itemsById?.[id]?.tags,
                setting: state.settingsById?.[id],
              };
            },
            from: (urlState, pathname) => {
              const id = getIdFromPathname(pathname);
              return {
                ...(urlState.tags
                  ? { itemsById: { [id]: { tags: urlState.tags } } }
                  : {}),
                ...(urlState.setting
                  ? { settingsById: { [id]: urlState.setting } }
                  : {}),
              };
            },
          }),
        },
      ),
    );
  }

  function MappedDisplay({
    store,
  }: {
    store: ReturnType<typeof createMappedStore>;
  }) {
    const state = store();
    const id = getIdFromPathname(window.location.pathname);
    const tags = state.itemsById[id]?.tags ?? [];
    const setting = state.settingsById[id] ?? '';
    return (
      <div>
        <span data-testid="tags">{JSON.stringify(tags)}</span>
        <span data-testid="setting">{setting}</span>
        <span data-testid="url">{window.location.search}</span>
        <button onClick={() => state.setTags(id, ['react', 'zustand'])}>
          Set Tags
        </button>
        <button onClick={() => state.setSetting(id, 'dark')}>
          Set Setting
        </button>
      </div>
    );
  }

  it('should serialize mapped state to URL', async () => {
    window.history.replaceState({}, '', '/view/page-1');
    const useStore = createMappedStore();
    render(<MappedDisplay store={useStore} />);

    await page.getByRole('button', { name: 'Set Tags' }).click();
    await expect
      .element(page.getByTestId('tags'))
      .toHaveTextContent('["react","zustand"]');

    const search = window.location.search;
    expect(search).toContain('state=');
    expect(search).not.toContain('itemsById');
  });

  it('should restore mapped state from URL on mount', async () => {
    const { stringify } = await import('./format/marked.js');
    const encoded = stringify({
      tags: ['typescript', 'testing'],
      setting: 'light',
    });
    window.history.replaceState({}, '', `/view/page-2?state=${encoded}`);

    const useStore = createMappedStore();
    render(<MappedDisplay store={useStore} />);

    await expect
      .element(page.getByTestId('tags'))
      .toHaveTextContent('["typescript","testing"]');
    await expect
      .element(page.getByTestId('setting'))
      .toHaveTextContent('light');
  });

  it('should not sync when select returns false for path', async () => {
    window.history.replaceState({}, '', '/home');
    // Earlier tests' stores rewrite their params 100ms after a pathname change.
    await new Promise(requestAnimationFrame);
    await new Promise(r => setTimeout(r, 150));
    window.history.replaceState({}, '', '/home');
    const useStore = createMappedStore();
    render(<MappedDisplay store={useStore} />);

    await page.getByRole('button', { name: 'Set Tags' }).click();

    expect(window.location.search).not.toContain('state=');
  });

  it('should not write defaults to URL after setDefaults', async () => {
    window.history.replaceState({}, '', '/view/page-1');
    const useStore = createMappedStore();

    const defaults = {
      itemsById: { 'page-1': { tags: ['default-a', 'default-b'] } },
      settingsById: { 'page-1': 'dark' },
    };

    useStore.setDefaults(defaults);
    useStore.setState(defaults);

    expect(window.location.search).not.toContain('state=');

    useStore.getState().setTags('page-1', ['custom']);

    function Display() {
      const state = useStore();
      return (
        <span data-testid="tags">
          {JSON.stringify(state.itemsById['page-1']?.tags ?? [])}
        </span>
      );
    }

    render(<Display />);
    await expect
      .element(page.getByTestId('tags'))
      .toHaveTextContent('["custom"]');
    expect(window.location.search).toContain('state=');
  });

  it('should preserve array element order across URL roundtrip', async () => {
    const { stringify } = await import('./format/marked.js');
    const originalTags = ['z-last', 'a-first', 'm-middle'];
    const encoded = stringify({
      tags: originalTags,
      setting: 'dark',
    });
    window.history.replaceState({}, '', `/view/page-1?state=${encoded}`);

    const useStore = createMappedStore();

    function Display() {
      const state = useStore();
      const tags = state.itemsById['page-1']?.tags ?? [];
      return <span data-testid="tags">{JSON.stringify(tags)}</span>;
    }

    render(<Display />);

    await expect
      .element(page.getByTestId('tags'))
      .toHaveTextContent(JSON.stringify(originalTags));

    expect(window.location.search).toContain('state=');

    // Setting same values again should not change the URL
    const prevSearch = window.location.search;
    useStore.getState().setTags('page-1', originalTags);
    expect(window.location.search).toBe(prevSearch);
  });

  it('a link sets the entry of an id that names an Object method', async () => {
    window.history.replaceState({}, '', '/view/page-1');
    const useStore = createMappedStore();
    const unsubscribe = follow(useStore);
    const href = useStore.href('/view/toString', {
      itemsById: { toString: { tags: ['a'] } },
    });

    window.history.pushState({}, '', href);
    await new Promise(r => setTimeout(r, 200));
    unsubscribe();

    expect(useStore.getState().itemsById.toString).toEqual({ tags: ['a'] });
    expect(href).toBe('/view/toString?state=tags@a');
    expect(window.location.search).toBe('?state=tags@a');
  });

  it('should clear the params of a renamed object the URL was created with', () => {
    window.history.replaceState({}, '', '/?f.a=x&f.b=y');
    const useStore = create<{ filters: Record<string, string> }>()(
      querystring(() => ({ filters: {} }), {
        format: plain,
        map: createMap({
          to: (state: { filters: Record<string, string> }) => ({
            f: state.filters,
          }),
          from: urlState => (urlState.f ? { filters: urlState.f } : {}),
        }),
      }),
    );
    expect(useStore.getState().filters).toEqual({ a: 'x', b: 'y' });

    useStore.setState({ filters: {} });

    expect(window.location.search).toBe('');
  });

  it('should handle multiple pages independently', async () => {
    window.history.replaceState({}, '', '/view/page-1');
    const useStore = createMappedStore();
    render(<MappedDisplay store={useStore} />);

    await page.getByRole('button', { name: 'Set Tags' }).click();
    await expect
      .element(page.getByTestId('tags'))
      .toHaveTextContent('["react","zustand"]');

    const storeState = useStore.getState();
    expect(storeState.itemsById['page-1']).toEqual({
      tags: ['react', 'zustand'],
    });
  });
});

describe('navigation', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('a cross-path address change sets the keys it carries and keeps the others', async () => {
    const useStore = createNavStore();
    await subscribe(useStore);
    useStore.setState({ count: 5, other: 3 });

    window.history.pushState({}, '', '/b?count=:7');
    await settle();

    expect(useStore.getState()).toMatchObject({ count: 7, other: 3 });
    expect(url()).toBe('/b?count=:7&other=:3');
  });

  it('setState then a pathname change writes the state to the new page', async () => {
    const useStore = createNavStore();
    await subscribe(useStore);

    useStore.setState({ count: 9 });
    window.history.pushState({}, '', '/b');
    await settle();

    expect(useStore.getState().count).toBe(9);
    expect(url()).toBe('/b?count=:9');
  });

  it('a query-only address change sets the key', async () => {
    const useStore = createNavStore();
    await subscribe(useStore);

    window.history.pushState({}, '', '/?count=:7');
    await settle();

    expect(useStore.getState().count).toBe(7);
    expect(url()).toBe('/?count=:7');
  });

  it('Back and Forward set the keys of the entry', async () => {
    const useStore = createNavStore();
    await subscribe(useStore);
    window.history.pushState({}, '', '/x?count=:2');
    await settle();
    window.history.pushState({}, '', '/y?count=:4');
    await settle();

    window.history.back();
    await settle();
    expect(window.location.pathname).toBe('/x');
    expect(useStore.getState().count).toBe(2);

    window.history.forward();
    await settle();
    expect(window.location.pathname).toBe('/y');
    expect(useStore.getState().count).toBe(4);
  });

  it('an action or setState right after a navigation applies after it', async () => {
    const useStore = createNavStore();
    await subscribe(useStore);

    window.history.pushState({}, '', '/b?count=:7&other=:2');
    useStore.getState().setCount(9);
    expect(useStore.getState()).toMatchObject({ count: 9, other: 2 });

    window.history.pushState({}, '', '/c?count=:8');
    useStore.setState({ count: 10 });
    expect(useStore.getState().count).toBe(10);

    await settle();
    expect(url()).toBe('/c?count=:10&other=:2');
  });

  it("a store unsubscribed before its write doesn't undo the store that replaced it", async () => {
    const replaced = createNavStore();
    const { unmount } = await subscribe(replaced);
    await settle();
    replaced.setState({ count: 5 });

    window.history.pushState({}, '', '/b?count=:5&tab=yes');
    // The store reads /b in this frame and would write 100ms later.
    await new Promise(requestAnimationFrame);
    await unmount();
    const useStore = createNavStore();
    await subscribe(useStore);
    useStore.setState({ count: 0 });
    await settle();

    expect(useStore.getState().count).toBe(0);
    expect(url()).toBe('/b?tab=yes');
  });

  it('the write a navigation owes lands when a new subscriber replaces the last one', async () => {
    const useStore = createNavStore();
    const unsubscribe = follow(useStore);
    await settle();
    useStore.setState({ count: 5 });

    window.history.pushState({}, '', '/b');
    // The store reads /b in this frame and writes 100ms later.
    await new Promise(requestAnimationFrame);
    unsubscribe();
    const unsubscribeNext = follow(useStore);
    await settle();
    unsubscribeNext();

    expect(url()).toBe('/b?count=:5');
  });

  it('pays the write a navigation owes while the page gets no frames', async () => {
    const useStore = createNavStore();
    const unsubscribe = follow(useStore);
    await settle();
    useStore.setState({ count: 5 });

    window.history.pushState({}, '', '/b');
    await new Promise(requestAnimationFrame);
    // A hidden page gets no animation frames.
    const { requestAnimationFrame: raf } = window;
    window.requestAnimationFrame = () => 0;
    try {
      await settle();
    } finally {
      window.requestAnimationFrame = raf;
      unsubscribe();
    }

    expect(url()).toBe('/b?count=:5');
  });

  it('a subscriber that unsubscribes in its callback stops the store following the URL', async () => {
    const useStore = createNavStore();
    const unsubscribe = follow(useStore, state => {
      if (state.count === 2) unsubscribe();
    });
    await settle();

    window.history.pushState({}, '', '/b?count=:2');
    await new Promise(requestAnimationFrame);
    window.history.pushState({}, '', '/c?count=:4');
    await settle();

    expect(useStore.getState().count).toBe(2);
  });

  it("a store a slow callback unsubscribes doesn't undo the store that replaced it", async () => {
    const replaced = createNavStore();
    let useStore = replaced;
    let unsubscribeNext = () => {};
    const unsubscribe = follow(replaced, state => {
      if (state.count !== 2) return;
      unsubscribe();
      useStore = createNavStore();
      unsubscribeNext = follow(useStore);
      useStore.setState({ count: 0 });
      // An unmount and render slower than the 100ms the write waits.
      const end = performance.now() + 150;
      while (performance.now() < end);
    });
    await settle();

    window.history.pushState({}, '', '/b?count=:2');
    await settle();
    await settle();
    unsubscribeNext();

    expect(useStore.getState().count).toBe(0);
    expect(url()).toBe('/b');
  });

  it("a store a callback unsubscribes and routes away from doesn't undo the store that replaced it", async () => {
    const replaced = createNavStore();
    const unsubscribe = follow(replaced, state => {
      if (state.count !== 5) return;
      unsubscribe();
      window.history.pushState({}, '', '/b');
    });
    await settle();

    replaced.getState().setCount(5);
    const useStore = createNavStore();
    const unsubscribeNext = follow(useStore);
    useStore.setState({ count: 0 });
    await settle();
    unsubscribeNext();

    expect(useStore.getState().count).toBe(0);
    expect(url()).toBe('/b');
  });

  it("a store without a subscriber doesn't write the navigation a failed update read", async () => {
    const useStore = createNavStore();
    useStore.setState({ other: 5 });

    window.history.pushState({}, '', '/b?count=:2');
    expect(() =>
      useStore.setState(() => {
        throw new Error('failed');
      }),
    ).toThrow('failed');
    window.history.pushState({}, '', '/b?count=:3');
    await settle();

    expect(useStore.getState().count).toBe(2);
    expect(url()).toBe('/b?count=:3');
  });

  it("a store unsubscribed by the navigation its timer reads doesn't write", async () => {
    const replaced = createNavStore();
    let useStore = replaced;
    let unsubscribeNext = () => {};
    const unsubscribe = follow(replaced, state => {
      if (state.count !== 4) return;
      unsubscribe();
      useStore = createNavStore();
      unsubscribeNext = follow(useStore);
      useStore.setState({ count: 0 });
    });
    await settle();

    window.history.pushState({}, '', '/b?count=:2');
    // The store reads /b in this frame and would write 100ms later.
    await new Promise(requestAnimationFrame);
    const { requestAnimationFrame: raf } = window;
    window.requestAnimationFrame = () => 0;
    try {
      // The store's last frame runs, so its timer reads /c.
      await new Promise(raf);
      window.history.pushState({}, '', '/c?count=:4');
      await settle();
    } finally {
      window.requestAnimationFrame = raf;
      unsubscribeNext();
    }

    expect(useStore.getState().count).toBe(0);
    expect(url()).toBe('/c');
  });

  it("a nested key the URL carries keeps the object's other keys", async () => {
    const useStore = createNavStore();
    await subscribe(useStore);

    window.history.pushState({}, '', '/b?filters=.tags@a');
    await settle();

    expect(useStore.getState().filters).toEqual({ tags: ['a'], sort: 'name' });
  });

  it("a param of a field select leaves out doesn't change the object", async () => {
    const useStore = create<{ filters: { shown: string; hidden: string } }>()(
      querystring(() => ({ filters: { shown: 'open', hidden: 'internal' } }), {
        format: json,
        select: () => ({ filters: { shown: true } }),
      }),
    );
    const unsubscribe = follow(useStore);

    window.history.pushState({}, '', '/b?filters={"hidden":"external"}');
    await settle();
    unsubscribe();

    expect(useStore.getState().filters).toEqual({
      shown: 'open',
      hidden: 'internal',
    });
  });

  it('a carried undefined clears the key, with syncUndefined', async () => {
    window.history.replaceState({}, '', '/?status=:undefined');
    const useStore = createNavStore({ syncUndefined: true });
    await subscribe(useStore);
    expect(useStore.getState().status).toBe(undefined);

    useStore.setState({ status: 'active' });
    window.history.pushState({}, '', '/b?status=:undefined');
    await settle();

    expect(useStore.getState().status).toBe(undefined);
    expect(url()).toBe('/b?status=:undefined');
  });

  it('ignores a carried undefined, without syncUndefined', async () => {
    const useStore = createNavStore();
    await subscribe(useStore);
    useStore.setState({ status: 'active' });

    window.history.pushState({}, '', '/b?status=:undefined');
    await settle();

    expect(useStore.getState().status).toBe('active');
    expect(url()).toBe('/b?status=active');
  });

  it('sets a selected key the state lacks', async () => {
    const useStore = createNavStore({
      select: () => ({ count: true, search: true }),
    });
    await subscribe(useStore);

    window.history.pushState({}, '', useStore.href('/b', { search: 'acme' }));
    await settle();

    expect(useStore.getState().search).toBe('acme');
    expect(url()).toBe('/b?search=acme');
  });

  it("sets a key the state lacks from the store's own namespace or prefix", async () => {
    for (const [options, expected] of [
      [{ key: 'state' }, '/b?state=search=acme'],
      [{ prefix: 'f_' }, '/b?f_search=acme'],
    ] as const) {
      window.history.replaceState({}, '', '/');
      const useStore = createNavStore(options);
      const unsubscribe = follow(useStore);

      window.history.pushState({}, '', useStore.href('/b', { search: 'acme' }));
      await settle();
      unsubscribe();

      expect(useStore.getState().search).toBe('acme');
      expect(url()).toBe(expected);
    }
  });

  it('leaves out a param named like an Object member, without select, key or prefix', async () => {
    const useStore = createNavStore();
    await subscribe(useStore);

    window.history.pushState({}, '', '/b?count=:7&toString=./sale');
    await settle();

    expect(useStore.getState().count).toBe(7);
    expect(Object.keys(useStore.getState())).not.toContain('toString');
  });

  it('sets a field named constructor that the URL carries', async () => {
    const useStore = create<{ constructor: string; page: number }>()(
      querystring(() => ({ constructor: 'basic', page: 1 }), { format: json }),
    );
    const unsubscribe = follow(useStore);

    window.history.pushState({}, '', '/p?constructor="adv"&page=2');
    await settle();
    unsubscribe();

    expect(useStore.getState()).toStrictEqual({ constructor: 'adv', page: 2 });
  });

  it.each(['constructor', 'toString'])(
    'keeps a selected field named %s that the URL no longer carries',
    async field => {
      window.history.replaceState({}, '', `/p?${field}=adv&page=:2`);
      const useStore = create<Record<string, unknown>>()(
        querystring(() => ({ [field]: 'basic', page: 1 }), {
          select: () => ({ [field]: true, page: true }),
        }),
      );
      const unsubscribe = follow(useStore);

      window.history.pushState({}, '', '/p?page=:3');
      await settle();
      unsubscribe();

      expect(useStore.getState()).toStrictEqual({ [field]: 'adv', page: 3 });
    },
  );

  it('sets a selected key the state lacks to a carried undefined, with syncUndefined', async () => {
    const useStore = createNavStore({
      syncUndefined: true,
      select: () => ({ count: true, search: true }),
    });
    await subscribe(useStore);

    window.history.pushState(
      {},
      '',
      useStore.href('/b', { search: undefined }),
    );
    await settle();

    expect('search' in useStore.getState()).toBe(true);
    expect(useStore.getState().search).toBe(undefined);
  });

  it('keeps the actions a param has the name of, nested too', async () => {
    const useStore = create<{
      search: (query: string) => void;
      filters: { tags: string[]; clear: () => void };
    }>()(
      querystring(() => ({
        search: () => {},
        filters: { tags: [], clear: () => {} },
      })),
    );
    const unsubscribe = follow(useStore);

    window.history.pushState({}, '', '/results?search=acme&filters=.clear=x');
    await settle();
    unsubscribe();

    expect(typeof useStore.getState().search).toBe('function');
    expect(typeof useStore.getState().filters.clear).toBe('function');
  });

  it('keeps an object holding an action, and merges into it', async () => {
    const useStore = create<{
      menu: { value: string; toggle: () => string };
    }>()(
      querystring(() => ({
        menu: { value: 'closed', toggle: () => 'toggled' },
      })),
    );
    const unsubscribe = follow(useStore);

    window.history.pushState({}, '', '/results?menu=expanded');
    await settle();
    expect(useStore.getState().menu.value).toBe('closed');
    expect(useStore.getState().menu.toggle()).toBe('toggled');

    window.history.pushState({}, '', '/results?menu=.value=open');
    await settle();
    expect(useStore.getState().menu.value).toBe('open');
    expect(useStore.getState().menu.toggle()).toBe('toggled');

    window.history.pushState({}, '', '/results?menu=.');
    await settle();
    unsubscribe();
    expect(useStore.getState().menu.value).toBe('open');
    expect(useStore.getState().menu.toggle()).toBe('toggled');
  });

  it('keeps an object holding an action deeper inside', async () => {
    const useStore = create<{ group: { nested?: { clear: () => number } } }>()(
      querystring(() => ({ group: { nested: { clear: () => 1 } } }), {
        format: json,
      }),
    );
    const unsubscribe = follow(useStore);

    window.history.pushState({}, '', useStore.href('/b', { group: {} }));
    await settle();
    unsubscribe();

    expect(useStore.getState().group.nested?.clear()).toBe(1);
  });

  it('reads a link when the state holds a circular object map.to leaves out', async () => {
    type Graph = { id: number; parent?: Graph };
    const graph: Graph = { id: 1 };
    graph.parent = graph;
    const useStore = create<{ graph: Graph; count: number }>()(
      querystring(() => ({ graph, count: 0 }), {
        map: {
          to: state => ({ id: state.graph.id, count: state.count }),
          from: urlState => ({
            graph: { id: urlState.id as number },
            count: urlState.count as number,
          }),
        },
      }),
    );
    const unsubscribe = follow(useStore);

    window.history.pushState(
      {},
      '',
      useStore.href('/b', { graph: { id: 2 }, count: 3 }),
    );
    await settle();
    unsubscribe();

    expect(useStore.getState().graph.id).toBe(2);
    expect(useStore.getState().count).toBe(3);
  });

  it('sets the rest of a link when map.from returns a circular object', async () => {
    type Filters = { region: string; self?: Filters };
    const preset: Filters = { region: 'EU' };
    preset.self = preset;
    const useStore = create<{ page: number; filters?: Filters }>()(
      querystring(() => ({ page: 1 }), {
        prefix: 'app_',
        map: {
          to: state => ({ page: state.page }),
          from: urlState => ({
            page: urlState.page as number,
            filters: preset,
          }),
        },
      }),
    );
    const unsubscribe = follow(useStore);

    window.history.pushState({}, '', '/report?app_page=:2');
    await settle();
    unsubscribe();

    expect(useStore.getState().page).toBe(2);
    expect(useStore.getState().filters?.region).toBe('EU');
    expect(url()).toBe('/report?app_page=:2');
  });

  it('leaves a class instance as it is', async () => {
    class Panel {
      #title = 'Panel';
      selected = 0;
      label() {
        return this.#title + ':' + this.selected;
      }
    }
    const panel = new Panel();
    const useStore = create<{ panel: Panel }>()(
      querystring(() => ({ panel }), {
        select: () => ({ panel: { selected: true } }),
      }),
    );
    const unsubscribe = follow(useStore);

    window.history.pushState({}, '', '/b?panel=.selected:5');
    await settle();
    unsubscribe();

    expect(useStore.getState().panel).toBe(panel);
    expect(panel.label()).toBe('Panel:0');
  });

  it('sets a plain object from another realm, as from an iframe', async () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const defaults = (frame.contentWindow as typeof window).eval(
      '({ status: "all" })',
    );
    const useStore = create<{ filter: { status: string } }>()(
      querystring(() => ({ filter: defaults })),
    );
    const statuses: string[] = [];
    const unsubscribe = follow(useStore, state =>
      statuses.push(state.filter.status),
    );

    window.history.pushState({}, '', '/list?filter=.status=paid');
    await settle();
    unsubscribe();
    frame.remove();

    expect(statuses).toStrictEqual(['paid']);
    expect(defaults.status).toBe('all');
  });

  it('sets the class instance map.from returns', async () => {
    class Panel {
      #id: number;
      constructor(id: number) {
        this.#id = id;
      }
      id() {
        return this.#id;
      }
    }
    const useStore = create<{ panel: Panel }>()(
      querystring(() => ({ panel: new Panel(1) }), {
        map: {
          to: state => ({ id: state.panel.id() }),
          from: urlState => ({ panel: new Panel(urlState.id as number) }),
        },
      }),
    );
    const unsubscribe = follow(useStore);

    window.history.pushState(
      {},
      '',
      useStore.href('/b', { panel: new Panel(2) }),
    );
    await settle();
    unsubscribe();

    expect(useStore.getState().panel.id()).toBe(2);
    expect(url()).toBe('/b?id=:2');
  });

  it('sets a class instance map.from returns inside an object', async () => {
    class Item {
      #id: number;
      constructor(id: number) {
        this.#id = id;
      }
      read() {
        return this.#id;
      }
    }
    const useStore = create<{ panel: { item: Item; label: string } }>()(
      querystring(() => ({ panel: { item: new Item(1), label: 'details' } }), {
        map: {
          to: state => ({ id: state.panel.item.read() }),
          from: urlState => ({
            panel: { item: new Item(urlState.id as number) } as {
              item: Item;
              label: string;
            },
          }),
        },
      }),
    );
    const unsubscribe = follow(useStore);

    window.history.pushState(
      {},
      '',
      useStore.href('/b', { panel: { item: new Item(2), label: 'details' } }),
    );
    await settle();
    unsubscribe();

    expect(useStore.getState().panel.item.read()).toBe(2);
    expect(useStore.getState().panel.label).toBe('details');
  });

  it('keeps an unchanged date, when another param changes', async () => {
    const useStore = create<{ since: Date }>()(
      querystring(() => ({ since: new Date('2025-01-01T00:00:00.000Z') }), {
        format: plain,
      }),
    );
    const since = new Date('2025-02-01T00:00:00.000Z');
    useStore.setState({ since });
    let calls = 0;
    const unsubscribe = follow(useStore, () => calls++);

    window.history.pushState(
      {},
      '',
      window.location.pathname + window.location.search + '&utm_source=x',
    );
    await settle();
    unsubscribe();

    expect(calls).toBe(0);
    expect(useStore.getState().since).toBe(since);
  });

  // The json format, counting its writes.
  const countedJson = (count: () => void) => ({
    ...json,
    stringify: (state: object) => (count(), json.stringify(state)),
    stringifyStandalone: (state: object) => (
      count(), json.stringifyStandalone(state)
    ),
  });

  describe('with a map that returns a Date subclass holding a zone', () => {
    class ZonedDate extends Date {
      constructor(
        time: number,
        public zone: string,
      ) {
        super(time);
      }
      toJSON() {
        return `${this.toISOString()}|${this.zone}`;
      }
    }
    type Zoned = { date: ZonedDate; page: number };
    const createZoned = (options: QueryStringOptions<Zoned> = {}) =>
      create<Zoned>()(
        querystring(() => ({ date: new ZonedDate(0, 'UTC'), page: 1 }), {
          format: json,
          ...options,
          map: {
            to: state => state,
            from: ({ date, page }) => {
              const [time, zone] = ((date as string) ?? '').split('|');
              return {
                ...(zone
                  ? { date: new ZonedDate(Date.parse(time), zone) }
                  : {}),
                ...(page === undefined ? {} : { page: page as number }),
              };
            },
          },
        }),
      );
    const search = (date: ZonedDate, page: number) =>
      `/?date=${encodeURIComponent(JSON.stringify(date))}&page=${page}`;

    it('keeps the date when the URL carries it unchanged and another param changes', async () => {
      const useStore = createZoned();
      const date = useStore.getState().date;
      const unsubscribe = follow(useStore);

      window.history.pushState({}, '', search(new ZonedDate(0, 'UTC'), 2));
      await settle();
      unsubscribe();

      expect(useStore.getState().page).toBe(2);
      expect(useStore.getState().date).toBe(date);
    });

    it.each([
      [false, 'nothing else', 0, '/?page=2'],
      [false, 'the date unchanged', 2, search(new ZonedDate(0, 'UTC'), 2)],
      ['view', 'nothing else', 0, '/?view=%7B%22page%22%3A2%7D'],
      [
        'view',
        'the date unchanged',
        2,
        `/?view=${encodeURIComponent(JSON.stringify({ date: new ZonedDate(0, 'UTC'), page: 2 }))}`,
      ],
    ] as const)(
      'with key %s and a URL to another page carrying %s, keeps the date and writes the format at most %i times before it sets the page',
      async (key, _carried, most, href) => {
        let writes = 0;
        let atUpdate: number | undefined;
        const useStore = createZoned({
          key,
          format: countedJson(() => writes++),
        });
        const date = useStore.getState().date;
        const unsubscribe = follow(useStore, state => {
          if (state.page === 2) atUpdate ??= writes;
        });
        await settle();
        writes = 0;

        window.history.pushState({}, '', href);
        await settle();
        unsubscribe();

        expect(useStore.getState().page).toBe(2);
        expect(useStore.getState().date).toBe(date);
        expect(atUpdate).toBeLessThanOrEqual(most);
      },
    );

    it('sets a date in another zone at the same time', async () => {
      const useStore = createZoned();
      const unsubscribe = follow(useStore);

      window.history.pushState(
        {},
        '',
        search(new ZonedDate(0, 'Europe/Paris'), 1),
      );
      await settle();
      unsubscribe();

      expect(useStore.getState().date.zone).toBe('Europe/Paris');
    });

    it('sets a link to another zone at the same time, keeps it in the address bar, and a new store reads it', async () => {
      const useStore = createZoned();
      const unsubscribe = follow(useStore);

      window.history.pushState(
        {},
        '',
        useStore.href('/', {
          date: new ZonedDate(0, 'America/New_York'),
          page: 2,
        }),
      );
      await settle();
      unsubscribe();

      expect(useStore.getState().date.zone).toBe('America/New_York');
      expect(url()).toBe(
        '/?date="1970-01-01T00:00:00.000Z|America/New_York"&page=2',
      );
      expect(createZoned().getState().date.zone).toBe('America/New_York');
    });
  });

  // Writes a tag from a private field.
  class Tag {
    #name: string;
    constructor(name: string) {
      this.#name = name;
    }
    toJSON() {
      return this.#name;
    }
  }

  it('writes a class value to the address bar when only its writer tells it from the default, and leaves it out at the default', async () => {
    const useStore = create<{ tag: Tag }>()(
      querystring(() => ({ tag: new Tag('all') }), { format: json }),
    );
    const unsubscribe = follow(useStore);

    useStore.setState({ tag: new Tag('paid') });
    expect(url()).toBe('/?tag="paid"');
    useStore.setState({ tag: new Tag('all') });
    expect(url()).toBe('/');
    unsubscribe();
  });

  it('writes a class value inside an object to the address bar only when its writer tells it from the default', async () => {
    const useStore = create<{ filter: { tag: Tag } }>()(
      querystring(() => ({ filter: { tag: new Tag('all') } }), {
        format: json,
      }),
    );
    const unsubscribe = follow(useStore);

    useStore.setState({ filter: { tag: new Tag('all') } });
    expect(url()).toBe('/');
    useStore.setState({ filter: { tag: new Tag('paid') } });
    expect(url()).toBe('/?filter={"tag":"paid"}');
    unsubscribe();
  });

  class Results {
    #page: number;
    constructor(page: number) {
      this.#page = page;
    }
    get label() {
      return `Results for page ${this.#page}`;
    }
  }
  type Listed = { page: number; results: Results };
  // Writes its value from a private field.
  class Sealed {
    #value: unknown;
    constructor(value: unknown) {
      this.#value = value;
    }
    toJSON() {
      return this.#value;
    }
  }

  it.each(
    ([false, 'view'] as const).flatMap(key => [
      [key, 'picks the page', ({ page }: Listed) => ({ page }), {}],
      [
        key,
        'leaves the class value out of the rest',
        ({ results: _left, ...params }: Listed) => params,
        {},
      ],
      [
        key,
        'makes a class value of the rest',
        ({ results: _left, ...params }: Listed) => ({
          page: new Sealed(params.page),
        }),
        {},
      ],
      ...(['constructor', 'prototype'] as const).map(field => [
        key,
        `leaves the class value out of the rest, with a field named ${field}`,
        ({ results: _left, ...params }: Listed) => params,
        { [field]: 'list' },
      ]),
    ]) as [false | 'view', string, QueryStringMap<Listed>['to'], object][],
  )(
    'with key %s and a map whose reader makes a class value from the page and whose writer %s, a link to another page sets the class value without writing the format first',
    async (key, _writer, to, fields) => {
      let writes = 0;
      let atUpdate: number | undefined;
      const createResults = () =>
        create<Listed>()(
          querystring(() => ({ page: 1, results: new Results(1), ...fields }), {
            key,
            format: countedJson(() => writes++),
            map: {
              to,
              from: ({ page }) =>
                page === undefined
                  ? {}
                  : {
                      page: page as number,
                      results: new Results(page as number),
                    },
            },
          }),
        );
      window.history.replaceState({}, '', '/list');
      const useStore = createResults();
      const unsubscribe = follow(useStore, state => {
        if (state.page === 2) atUpdate ??= writes;
      });
      await settle();
      const href = useStore.href('/list', { page: 2 });
      writes = 0;

      window.history.pushState({}, '', href);
      await settle();
      unsubscribe();

      expect(useStore.getState().page).toBe(2);
      expect(atUpdate).toBe(0);
      expect(useStore.getState().results.label).toBe('Results for page 2');
      expect(createResults().getState().results.label).toBe(
        'Results for page 2',
      );
      expect(useStore.getState()).toMatchObject(fields);
    },
  );

  it.each([false, 'view'] as const)(
    'with key %s and a map whose writer reads a class value its reader makes anew, a navigation to another page keeps it and writes the format at most twice before it sets the page',
    async key => {
      class Badge {
        #name = 'same';
        get name() {
          return this.#name;
        }
      }
      let writes = 0;
      let atUpdate: number | undefined;
      window.history.replaceState({}, '', '/list');
      const useStore = create<{ page: number; badge: Badge }>()(
        querystring(() => ({ page: 1, badge: new Badge() }), {
          key,
          format: countedJson(() => writes++),
          map: {
            to: ({ page, badge }) => ({ page, name: badge.name }),
            from: ({ page }) =>
              page === undefined
                ? {}
                : { page: page as number, badge: new Badge() },
          },
        }),
      );
      const badge = useStore.getState().badge;
      const unsubscribe = follow(useStore, state => {
        if (state.page === 2) atUpdate ??= writes;
      });
      await settle();
      writes = 0;

      window.history.pushState(
        {},
        '',
        key === false ? '/list?page=2' : '/list?view=%7B%22page%22%3A2%7D',
      );
      await settle();
      unsubscribe();

      expect(useStore.getState().page).toBe(2);
      expect(useStore.getState().badge).toBe(badge);
      expect(atUpdate).toBeLessThanOrEqual(2);
    },
  );

  it.each([
    [false, '/?page=2', '/?page=2&filters={"tag":"paid"}'],
    ['view', '/?view={"page":2}', '/?view={"filters":{"tag":"paid"},"page":2}'],
  ] as const)(
    'with key %s and a format that writes the tag of a circular filter, writes the tag only when it differs from the default',
    (key, unchanged, changed) => {
      type Filters = { tag: Tag; self?: Filters };
      const filters = (tag: string) => {
        const node: Filters = { tag: new Tag(tag) };
        node.self = node;
        return node;
      };
      // Writes the filter's tag, not the filter's link to itself.
      const wire = (state: { filters?: Filters; page?: number }) => ({
        ...(state.filters && { filters: { tag: state.filters.tag } }),
        ...(state.page !== undefined && { page: state.page }),
      });
      const useStore = create<{ filters: Filters; page: number }>()(
        querystring(() => ({ filters: filters('all'), page: 1 }), {
          key,
          format: {
            ...json,
            stringify: state => json.stringify(wire(state)),
            stringifyStandalone: state => json.stringifyStandalone(wire(state)),
          },
        }),
      );
      const unsubscribe = follow(useStore);

      useStore.setState({ filters: filters('all'), page: 2 });
      expect(url()).toBe(unchanged);
      useStore.setState({ filters: filters('paid') });
      expect(url()).toBe(changed);
      unsubscribe();
    },
  );

  it('with a map that returns 12 class values, writes the format at most 4 times per state change', async () => {
    class Facet {
      constructor(public value: string) {}
    }
    const names = Array.from({ length: 12 }, (_, i) => `facet${i}`);
    let writes = 0;
    const useStore = create<Record<string, string>>()(
      querystring(() => Object.fromEntries(names.map(name => [name, 'all'])), {
        format: {
          ...marked,
          stringifyStandalone: state => (
            writes++, marked.stringifyStandalone(state)
          ),
        },
        map: {
          to: state =>
            Object.fromEntries(
              Object.entries(state).map(([name, value]) => [
                name,
                new Facet(value),
              ]),
            ),
          from: urlState =>
            Object.fromEntries(
              Object.entries(urlState).map(([name, value]) => [
                name,
                (value as Facet).value,
              ]),
            ),
        },
      }),
    );
    const unsubscribe = follow(useStore);
    await settle();
    writes = 0;

    useStore.setState({ facet0: 'red' });
    expect(url()).toBe('/?facet0=.value=red');
    expect(writes).toBeLessThanOrEqual(4);
    unsubscribe();
  });

  it("sets a class instance map.from returns for a field map.to doesn't write, when its fields differ", async () => {
    class Layout {
      constructor(public columns: number) {}
    }
    const useStore = create<{ layout: Layout; page: number }>()(
      querystring(() => ({ layout: new Layout(1), page: 1 }), {
        map: {
          to: ({ page }) => ({ page }),
          from: ({ page }) =>
            page === undefined
              ? {}
              : {
                  page: page as number,
                  layout: new Layout((page as number) > 1 ? 3 : 1),
                },
        },
      }),
    );
    const unsubscribe = follow(useStore);

    window.history.pushState({}, '', '/?page=:2');
    await settle();
    unsubscribe();

    expect(useStore.getState()).toMatchObject({ page: 2 });
    expect(useStore.getState().layout.columns).toBe(3);
  });

  it("reads the URL with the initial state's types, like at creation", async () => {
    const useStore = create<{ id: string | number }>()(
      querystring(() => ({ id: 'none' }), { format: plain }),
    );
    const unsubscribe = follow(useStore);
    useStore.setState({ id: 12 });

    window.history.pushState({}, '', '/b?id=007');
    await settle();
    unsubscribe();

    expect(useStore.getState().id).toBe('007');
    expect(url()).toBe('/b?id=007');
  });

  it("doesn't read its own writes", async () => {
    let parses = 0;
    const useStore = createNavStore({
      format: {
        ...marked,
        parseStandalone: (params, ctx) => {
          parses++;
          return marked.parseStandalone(params, ctx);
        },
      },
    });
    await subscribe(useStore);
    await settle();
    const parsesBefore = parses;

    useStore.setState({ count: 5 });
    await settle();

    expect(url()).toBe('/?count=:5');
    expect(parses).toBe(parsesBefore);
  });

  it('reads the URL it was created on once, and writes it once subscribed', async () => {
    window.history.replaceState({}, '', '/?count=:2&other=:0');
    let parses = 0;
    const useStore = createNavStore({
      format: {
        ...marked,
        parseStandalone: (params, ctx) => {
          parses++;
          return marked.parseStandalone(params, ctx);
        },
      },
    });
    const unsubscribe = follow(useStore);
    await settle();
    unsubscribe();

    expect(useStore.getState().count).toBe(2);
    expect(parses).toBe(1);
    expect(url()).toBe('/?count=:2');
  });

  it('keeps the value it read into a class instance at creation in the URL', async () => {
    class Filter {
      rating = 0;
    }
    window.history.replaceState({}, '', '/results?filter=.rating:4');
    const useStore = create<{ filter: Filter; page: number }>()(
      querystring(() => ({ filter: new Filter(), page: 1 }), {
        select: () => ({ filter: { rating: true }, page: true }),
      }),
    );
    const unsubscribe = follow(useStore);
    await settle();
    expect(url()).toBe('/results?filter=.rating:4');

    useStore.setState({ page: 2 });
    unsubscribe();
    expect(useStore.getState().filter.rating).toBe(4);
    expect(url()).toBe('/results?filter=.rating:4&page=:2');
  });

  it("ignores params that aren't keys of the store", async () => {
    const useStore = createNavStore();
    await subscribe(useStore);

    window.history.pushState({}, '', '/?page=3');
    await settle();
    expect('page' in useStore.getState()).toBe(false);

    window.history.pushState({}, '', '/');
    await settle();
    expect(url()).toBe('/');
  });

  it("keeps the references of keys a navigation doesn't change", async () => {
    const useStore = createNavStore();
    await subscribe(useStore);
    const { filters } = useStore.getState();

    window.history.pushState({}, '', '/b?count=:7');
    await settle();

    expect(useStore.getState().count).toBe(7);
    expect(useStore.getState().filters).toBe(filters);
  });

  it('reads the URL again when it is subscribed again', async () => {
    const useStore = createNavStore();
    const { unmount } = await subscribe(useStore);
    await settle();
    await unmount();

    window.history.pushState({}, '', '/b?count=:7');
    await subscribe(useStore);
    await settle();

    expect(useStore.getState().count).toBe(7);
  });

  it("a store a component created doesn't write to a later page after the component unmounts", async () => {
    const createStore = () =>
      create<{ step: number }>()(querystring(() => ({ step: 0 })));
    let store!: ReturnType<typeof createStore>;
    function Page() {
      const [useStore] = useState(createStore);
      useStore(state => state.step);
      store = useStore;
      return null;
    }
    const { unmount } = await render(<Page />);
    store.setState({ step: 5 });
    expect(url()).toBe('/?step=:5');
    await unmount();

    window.history.pushState({}, '', '/other-page');
    await settle();
    expect(url()).toBe('/other-page');

    window.history.pushState({}, '', '/other-page?step=:7');
    await settle();
    expect(store.getState().step).toBe(5);
  });

  it("a store that was replaced doesn't undo the store that replaced it", async () => {
    const replaced = createNavStore();
    const { unmount } = await subscribe(replaced);
    replaced.setState({ count: 5 });
    await settle();
    await unmount();

    const useStore = createNavStore();
    await subscribe(useStore);
    useStore.setState({ count: 0 });
    await settle();
    expect(useStore.getState().count).toBe(0);
    expect(url()).toBe('/');

    window.history.pushState({}, '', '/b');
    await settle();
    expect(useStore.getState().count).toBe(0);
    expect(url()).toBe('/b');
  });
});
