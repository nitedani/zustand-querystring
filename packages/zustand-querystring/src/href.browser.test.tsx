import { describe, it, expect, beforeEach } from 'vitest';
import { create } from 'zustand';
import { querystring } from './middleware.js';
import type { QueryStringOptions } from './middleware.js';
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

interface CustomersState {
  status: string;
  page: number;
  sort: string;
  search: string;
}

function createCustomersStore(
  options: QueryStringOptions<CustomersState> = {},
) {
  return create<CustomersState>()(
    querystring(
      () => ({ status: 'all', page: 1, sort: 'name', search: '' }),
      options,
    ),
  );
}

describe('href', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('writes the passed keys at their initial value too, so a link can clear a filter', async () => {
    const useStore = createNavStore();
    await subscribe(useStore);
    useStore.setState({ other: 3, status: 'active' });

    const href = useStore.href('/b', { status: 'all' });
    expect(decodeURIComponent(href)).toBe('/b?status=all');

    window.history.pushState({}, '', href);
    await settle();
    expect(useStore.getState().status).toBe('all');
    expect(useStore.getState().other).toBe(3);
    expect(url()).toBe('/b?other=:3');
  });

  it('carries the initial state plus the passed keys, never the rest of the current state', () => {
    const useStore = createCustomersStore();
    useStore.setState({ status: 'active', page: 3, search: 'acme' });
    const nav = useStore.href('/customers');
    const paid = useStore.href('/customers', { status: 'paid' });

    expect(nav).toBe('/customers');
    expect(paid).toBe('/customers?status=paid');

    window.history.replaceState({}, '', paid);
    expect(createCustomersStore().getState()).toStrictEqual({
      status: 'paid',
      page: 1,
      sort: 'name',
      search: '',
    });
  });

  it('carries the current state that is passed', () => {
    const useStore = createCustomersStore();
    useStore.setState({ status: 'active', page: 3, search: 'acme' });

    const href = useStore.href('/customers', {
      ...useStore.getState(),
      status: 'paid',
    });
    expect(decodeURIComponent(href)).toBe(
      '/customers?status=paid&page=:3&search=acme',
    );
  });

  it('with a map that returns new class instances, leaves out the values a link does not change', () => {
    class SearchParam {
      constructor(public value: string) {}
    }
    const useStore = createCustomersStore({
      map: {
        to: state => ({
          search: new SearchParam(state.search),
          page: state.page,
        }),
        from: ({ search, page }) => ({
          search: (search as SearchParam | undefined)?.value,
          page: page as number | undefined,
        }),
      },
    });
    useStore.setState({ search: 'acme', page: 3 });

    expect(useStore.href('/customers')).toBe('/customers');
    expect(decodeURIComponent(useStore.href('/customers', { page: 2 }))).toBe(
      '/customers?page=:2',
    );
  });

  it('with a map, a click resets a date the app changed in place after an earlier link', async () => {
    const useStore = create<{ date: Date; page: number }>()(
      querystring(() => ({ date: new Date('2026-01-01'), page: 1 }), {
        map: {
          to: ({ date, page }) => ({ date: date.toISOString(), page }),
          from: ({ date, page }) => ({
            ...(date === undefined ? {} : { date: new Date(date as string) }),
            ...(page === undefined ? {} : { page: page as number }),
          }),
        },
      }),
    );
    const unsubscribe = follow(useStore);
    useStore.href('/list', { page: 2 });
    useStore.getState().date.setUTCDate(3);

    const href = useStore.href('/list', { date: new Date('2026-01-01') });
    window.history.pushState({}, '', href);
    await settle();
    unsubscribe();

    expect(href).toBe('/list?date=2026-01-01T00:00:00.000Z');
    expect(useStore.getState().date).toStrictEqual(new Date('2026-01-01'));
  });

  it('with a map whose param name depends on a field, a click applies the passed value', async () => {
    const useStore = create<{ mode: string; page: number }>()(
      querystring(() => ({ mode: 'simple', page: 1 }), {
        map: {
          to: state =>
            state.mode === 'simple'
              ? { simplePage: state.page }
              : { advancedPage: state.page },
          from: urlState =>
            'advancedPage' in urlState
              ? { mode: 'advanced', page: urlState.advancedPage as number }
              : { mode: 'simple', page: urlState.simplePage as number },
        },
      }),
    );
    const unsubscribe = follow(useStore);
    useStore.setState({ mode: 'advanced', page: 3 });

    const href = useStore.href('/list', { page: 2 });
    window.history.pushState({}, '', href);
    await settle();
    unsubscribe();

    expect(decodeURIComponent(href)).toBe('/list?advancedPage=:2');
    expect(useStore.getState()).toMatchObject({ mode: 'advanced', page: 2 });
  });

  it('with a map whose reader takes a param name from another param, a click applies the passed value', async () => {
    const useStore = create<{ category: string; amount: number }>()(
      querystring(() => ({ category: 'color', amount: 1 }), {
        map: {
          to: ({ category, amount }) => ({ category, [category]: amount }),
          from: urlState => {
            const category = urlState.category as string | undefined;
            return category !== undefined && category in urlState
              ? { category, amount: urlState[category] as number }
              : {};
          },
        },
      }),
    );
    const unsubscribe = follow(useStore);
    useStore.setState({ category: 'size', amount: 3 });

    const href = useStore.href('/list', { amount: 2 });
    window.history.pushState({}, '', href);
    await settle();
    unsubscribe();

    expect(decodeURIComponent(href)).toBe('/list?category=size&size=:2');
    expect(useStore.getState()).toMatchObject({ category: 'size', amount: 2 });
  });

  it.each([
    [false, 'writes', '/list?codec="v2"&units="absolute"&page=2'],
    ['view', 'writes', '/list?view={"codec":"v2","units":"absolute","page":2}'],
    [false, "doesn't write", '/list?codec="v2"&units="absolute"&page=2'],
    [
      'view',
      "doesn't write",
      '/list?view={"codec":"v2","units":"absolute","page":2}',
    ],
  ] as const)(
    'with key %s and a map that %s the layout and reads a page without units as a grid page, a click keeps the layout and a new tab opens the page',
    async (key, layout, link) => {
      type View = {
        codec: string;
        units: string;
        layout: string;
        page: number;
      };
      const options: QueryStringOptions<View> = {
        key,
        format: json,
        map: {
          to: view =>
            layout === 'writes'
              ? view
              : { codec: view.codec, units: view.units, page: view.page },
          // A link from before units has its page in the grid layout.
          from: ({ page, ...view }) => {
            if (page === undefined || view.codec === undefined) return view;
            return (
              view.units === undefined
                ? { ...view, page, layout: 'grid' }
                : { ...view, page }
            ) as Partial<View>;
          },
        },
      };
      const createView = () =>
        create<View>()(
          querystring(
            () => ({ codec: 'v2', units: 'relative', layout: 'grid', page: 1 }),
            options,
          ),
        );
      const useStore = createView();
      const unsubscribe = follow(useStore);
      useStore.setState({ units: 'absolute', layout: 'list', page: 3 });

      const href = useStore.href('/list', { page: 2 });
      window.history.pushState({}, '', href);
      await settle();
      unsubscribe();

      expect(decodeURIComponent(href)).toBe(link);
      expect(useStore.getState()).toMatchObject({
        units: 'absolute',
        layout: 'list',
        page: 2,
      });
      window.history.replaceState({}, '', href);
      expect(createView().getState()).toMatchObject({
        codec: 'v2',
        units: 'absolute',
        layout: 'grid',
        page: 2,
      });
    },
  );

  it.each([
    [false, '/list?q="paid"&codec="class"'],
    ['view', '/list?view={"q":"paid","codec":"class"}'],
  ] as const)(
    'with key %s and a map whose reader makes a class filter only for a marked link, a click sets the passed filter',
    async (key, link) => {
      class Filter {
        constructor(public status: string) {}
      }
      const createFiltered = () =>
        create<{ filter: Filter }>()(
          querystring(() => ({ filter: new Filter('all') }), {
            key,
            format: json,
            map: {
              to: ({ filter }) => ({ q: filter.status, codec: 'class' }),
              // A link from before the marker holds a plain filter.
              from: ({ q, codec }) =>
                q === undefined
                  ? {}
                  : {
                      filter:
                        codec === 'class'
                          ? new Filter(q as string)
                          : { status: q as string },
                    },
            },
          }),
        );
      const useStore = createFiltered();
      const unsubscribe = follow(useStore);

      const href = useStore.href('/list', { filter: new Filter('paid') });
      window.history.pushState({}, '', href);
      await settle();
      unsubscribe();

      expect(decodeURIComponent(href)).toBe(link);
      expect(useStore.getState().filter.status).toBe('paid');
      expect(createFiltered().getState().filter.status).toBe('paid');
    },
  );

  it.each([
    [false, 'link'],
    [false, 'typed'],
    ['view', 'link'],
    ['view', 'typed'],
  ] as const)(
    'with key %s and a map whose reader sets one reset object for two filters, a %s page keeps the class filter',
    async (key, source) => {
      class Filter {
        constructor(public status: string) {}
      }
      window.history.replaceState({}, '', '/list');
      const useStore = create<{
        page: number;
        left: { status: string };
        right: Filter;
      }>()(
        querystring(
          () => ({
            page: 1,
            left: { status: 'all' },
            right: new Filter('protected'),
          }),
          {
            key,
            format: json,
            map: {
              to: ({ page, right }) => ({
                page,
                codec: 'safe',
                status: right.status,
              }),
              // A link from before the marker resets both filters.
              from: ({ page, codec }) => {
                if (page === undefined) return {};
                if (codec === 'safe') return { page: page as number };
                const reset = { status: 'all' };
                return { page: page as number, left: reset, right: reset };
              },
            },
          },
        ),
      );
      const before = useStore.getState().right;
      useStore.setState({ page: 3 });
      const unsubscribe = follow(useStore);

      const href =
        source === 'link'
          ? useStore.href('/list', { page: 2 })
          : key === false
            ? '/list?page=2'
            : '/list?view=%7B%22page%22%3A2%7D';
      window.history.pushState({}, '', href);
      await settle();
      unsubscribe();

      expect(useStore.getState().page).toBe(2);
      expect(useStore.getState().right).toBe(before);
      expect(useStore.getState().right.status).toBe('protected');
    },
  );

  it.each([
    [false, '/list?left={"page":2}&right={"page":2}'],
    ['view', '/list?view={"left":{"page":2},"right":{"page":2}}'],
  ] as const)(
    'with key %s and a map whose reader returns one object for two panes on the same page, a click and a new store keep each pane its search',
    async (key, link) => {
      type Pane = { page: number; search: string };
      const createPanes = () =>
        create<{ left: Pane; right: Pane }>()(
          querystring(
            () => ({
              left: { page: 1, search: 'left' },
              right: { page: 1, search: 'right' },
            }),
            {
              key,
              format: json,
              map: {
                to: ({ left, right }) => ({
                  left: { page: left.page },
                  right: { page: right.page },
                  codec: 'split',
                }),
                // A link from before the marker holds one pane for both.
                from: ({ left, right, codec }) => {
                  const panes = { left, right } as {
                    left?: Pane;
                    right?: Pane;
                  };
                  if (
                    panes.left &&
                    panes.right &&
                    panes.left.page === panes.right.page &&
                    codec !== 'split'
                  )
                    return { left: panes.left, right: panes.left };
                  return {
                    ...(panes.left && { left: panes.left }),
                    ...(panes.right && { right: panes.right }),
                  };
                },
              },
            },
          ),
        );
      window.history.replaceState({}, '', '/list');
      const useStore = createPanes();
      const unsubscribe = follow(useStore);

      const href = useStore.href('/list', {
        left: { page: 2 },
        right: { page: 2 },
      } as Partial<{ left: Pane; right: Pane }>);
      window.history.pushState({}, '', href);
      await settle();
      unsubscribe();

      expect(decodeURIComponent(href)).toBe(link);
      expect(useStore.getState()).toStrictEqual({
        left: { page: 2, search: 'left' },
        right: { page: 2, search: 'right' },
      });
      window.history.replaceState({}, '', href);
      expect(createPanes().getState()).toStrictEqual({
        left: { page: 2, search: 'left' },
        right: { page: 2, search: 'right' },
      });
    },
  );

  it('with a map packing fields into one param, a click keeps the packed field the link leaves out', async () => {
    const useStore = createCustomersStore({
      map: {
        to: state => ({
          q: `${state.status}-${state.page}`,
          sort: state.sort,
          search: state.search,
        }),
        from: ({ q, ...rest }) => {
          if (typeof q !== 'string') return rest;
          const [status, page] = q.split('-');
          return { ...rest, status, page: Number(page) };
        },
      },
    });
    const unsubscribe = follow(useStore);
    useStore.setState({ status: 'active', page: 3, search: 'acme' });

    const unchanged = useStore.href('/customers', { status: 'active' });
    const href = useStore.href('/customers', { status: 'paid' });

    window.history.pushState({}, '', href);
    await settle();
    unsubscribe();
    expect(unchanged).toBe('/customers?q=active-3');
    expect(href).toBe('/customers?q=paid-3');
    expect(useStore.getState()).toMatchObject({
      status: 'paid',
      page: 3,
      search: 'acme',
    });
  });

  it('with a map packing nested fields into one param, a click keeps the nested field the link leaves out', async () => {
    const useStore = create<{ filters: { status: string; page?: number } }>()(
      querystring(() => ({ filters: { status: 'all', page: 1 } }), {
        select: () => ({ filters: { status: true, page: true } }),
        map: {
          to: state => ({
            q: `${state.filters.status}-${state.filters.page ?? 1}`,
          }),
          from: ({ q }) => {
            const [status, page] = String(q).split('-');
            return { filters: { status, page: Number(page) } };
          },
        },
      }),
    );
    const unsubscribe = follow(useStore);
    useStore.setState({ filters: { status: 'active', page: 3 } });

    const href = useStore.href('/list', { filters: { status: 'paid' } });
    window.history.pushState({}, '', href);
    await settle();
    unsubscribe();

    expect(href).toBe('/list?q=paid-3');
    expect(useStore.getState().filters).toEqual({ status: 'paid', page: 3 });
  });

  it('building a link leaves a class instance whose field is an accessor as it is', () => {
    class Filter {
      storage = { status: 'all' };
      get status() {
        return this.storage.status;
      }
      set status(status: string) {
        this.storage.status = status;
      }
    }
    const useStore = create<{ filter: { status: string }; page: number }>()(
      querystring(() => ({ filter: new Filter(), page: 1 }), {
        select: () => ({ filter: { status: true }, page: true }),
      }),
    );

    const href = useStore.href('/list', { filter: { status: 'paid' } });
    useStore.setState({ page: 2 });

    expect(decodeURIComponent(href)).toBe('/list?filter=.status=paid');
    expect(useStore.getState().filter.status).toBe('all');
    expect(url()).toBe('/?page=:2');
  });

  it('with a map packing fields into an object param, writes the whole param, so a reader needing all of it follows the link', async () => {
    const options: QueryStringOptions<CustomersState> = {
      map: {
        to: ({ status, page }) => ({ q: { status, page } }),
        // Reads q only when it holds both fields.
        from: ({ q }) => {
          const { status, page } = (q ?? {}) as Partial<CustomersState>;
          return status === undefined || page === undefined
            ? {}
            : { status, page };
        },
      },
    };
    const useStore = createCustomersStore(options);
    const unsubscribe = follow(useStore);
    useStore.setState({ status: 'active', page: 3, search: 'acme' });

    const href = useStore.href('/customers', { status: 'paid' });
    window.history.pushState({}, '', href);
    await settle();
    unsubscribe();

    expect(decodeURIComponent(href)).toBe('/customers?q=.status=paid,page:3');
    expect(useStore.getState()).toMatchObject({ status: 'paid', page: 3 });
    window.history.replaceState({}, '', href);
    expect(createCustomersStore(options).getState()).toMatchObject({
      status: 'paid',
      page: 3,
      search: '',
    });
  });

  it('a store created on a URL that sets a field of a class instance with a private field writes and links it', () => {
    class Filter {
      #scale = 2;
      rating = 0;
      get scaled() {
        return this.rating * this.#scale;
      }
      label() {
        return `${this.rating * this.#scale} of 10`;
      }
    }
    type State = { filter: { rating: number }; page: number };
    for (const [options, written] of [
      [
        {
          select: () => ({
            filter: { rating: true, scaled: true },
            page: true,
          }),
        },
        '/list?filter=.rating:4,scaled:8&page=:2',
      ],
      [
        {
          map: {
            to: ({ filter, page }) => ({
              filter: {
                rating: filter.rating,
                label: (filter as Filter).label(),
              },
              page,
            }),
            from: ({ filter, page }) => ({
              ...(filter ? { filter: filter as { rating: number } } : {}),
              ...(page === undefined ? {} : { page: page as number }),
            }),
          },
        },
        '/list?filter=.rating:4,label=8 of 10&page=:2',
      ],
    ] as [QueryStringOptions<State>, string][]) {
      window.history.replaceState({}, '', '/list?filter=.rating:4');
      const useStore = create<State>()(
        querystring(() => ({ filter: new Filter(), page: 1 }), options),
      );

      useStore.setState({ page: 2 });
      expect(url()).toBe(written);
      expect(decodeURIComponent(useStore.href('/list', { page: 3 }))).toBe(
        '/list?page=:3',
      );
    }
  });

  it('links a value a navigation set in a class instance state', async () => {
    class Filter {
      rating = 0;
    }
    const createFilterStore = () =>
      create<Filter>()(querystring(() => new Filter()));
    window.history.replaceState({}, '', '/list');
    const useStore = createFilterStore();
    const unsubscribe = follow(useStore);

    window.history.pushState({}, '', '/list?rating=:4');
    await expect.poll(() => useStore.getState().rating).toBe(4);
    const href = useStore.href('/list', { rating: useStore.getState().rating });
    unsubscribe();

    expect(decodeURIComponent(href)).toBe('/list?rating=:4');
    window.history.replaceState({}, '', href);
    expect(createFilterStore().getState().rating).toBe(4);
  });

  it('clears an object filter whose initial value is empty', async () => {
    const useStore = create<{ filters: { query?: string } }>()(
      querystring(() => ({ filters: {} })),
    );
    const unsubscribe = follow(useStore);
    useStore.setState({ filters: { query: 'x' } });

    window.history.pushState(
      {},
      '',
      useStore.href('/results', { filters: {} }),
    );
    await settle();
    unsubscribe();

    expect(useStore.getState().filters).toEqual({});
    expect(url()).toBe('/results');
  });

  it('with a map that writes an unset filter field as a value, a link passing undefined clears it on a click', async () => {
    const useStore = create<{ filter: { status?: string } }>()(
      querystring<{ filter: { status?: string } }>(() => ({ filter: {} }), {
        map: {
          to: ({ filter }) => ({ status: filter.status ?? 'none' }),
          from: ({ status }) =>
            status === undefined
              ? {}
              : {
                  filter: status === 'none' ? {} : { status: status as string },
                },
        },
      }),
    );
    const unsubscribe = follow(useStore);
    useStore.setState({ filter: { status: 'paid' } });

    const href = useStore.href('/customers', { filter: { status: undefined } });
    window.history.pushState({}, '', href);
    await settle();
    unsubscribe();

    expect(href).toBe('/customers?status=none');
    expect(useStore.getState().filter).toStrictEqual({});
  });

  it('clears an object filter with the plain format, in standalone and namespaced mode', async () => {
    for (const options of [{}, { key: 'state' }]) {
      window.history.replaceState({}, '', '/');
      const useStore = create<{ filters: { region?: string } }>()(
        querystring(() => ({ filters: {} }), { ...options, format: plain }),
      );
      const unsubscribe = follow(useStore);
      useStore.setState({ filters: { region: 'EU' } });

      window.history.pushState(
        {},
        '',
        useStore.href('/results', { filters: {} }),
      );
      await settle();
      unsubscribe();

      expect(useStore.getState().filters).toEqual({});
      expect(url()).toBe('/results');
    }
  });

  it('clears an object filter the initial state lacks, with the plain format', async () => {
    for (const options of [{}, { key: 'state', prefix: 'a_' }]) {
      window.history.replaceState({}, '', '/');
      const useStore = create<{ filters?: { region?: string } }>()(
        querystring(() => ({}), {
          ...options,
          format: plain,
          select: () => ({ filters: true }),
        }),
      );
      const unsubscribe = follow(useStore);
      useStore.setState({ filters: { region: 'EU' } });

      window.history.pushState(
        {},
        '',
        useStore.href('/results', { filters: {} }),
      );
      await settle();
      unsubscribe();

      expect(useStore.getState().filters).toEqual({});
    }
  });

  it('clears only the fields select syncs in an object', async () => {
    const useStore = create<{
      filters: { query?: string; localSort: string; reset: () => number };
    }>()(
      querystring(
        () => ({
          filters: { query: 'default', localSort: 'newest', reset: () => 1 },
        }),
        { select: () => ({ filters: { query: true } }) },
      ),
    );
    const unsubscribe = follow(useStore);
    useStore.setState(state => ({
      filters: { ...state.filters, query: 'open', localSort: 'oldest' },
    }));

    window.history.pushState(
      {},
      '',
      useStore.href('/report', {
        filters: {} as ReturnType<typeof useStore.getState>['filters'],
      }),
    );
    await settle();
    unsubscribe();

    expect('query' in useStore.getState().filters).toBe(false);
    expect(useStore.getState().filters.localSort).toBe('oldest');
    expect(useStore.getState().filters.reset()).toBe(1);
  });

  it('keeps a cleared object filter in the URL, so a reload keeps it cleared', async () => {
    const initial = () => ({
      filters: { query: 'default', localSort: 'newest' } as {
        query?: string;
        localSort?: string;
      },
    });
    const useStore = create<ReturnType<typeof initial>>()(querystring(initial));
    const unsubscribe = follow(useStore);

    window.history.pushState({}, '', useStore.href('/report', { filters: {} }));
    await settle();
    unsubscribe();
    expect(useStore.getState().filters).toEqual({});

    const reloaded = create<ReturnType<typeof initial>>()(querystring(initial));
    expect(reloaded.getState().filters).toEqual({});
  });

  it('keeps a filter select syncs cleared in the URL, so a reload keeps it cleared', () => {
    const createFiltersStore = () =>
      create<{ filters: { query?: string; localSort: string } }>()(
        querystring(
          () => ({ filters: { query: 'default', localSort: 'newest' } }),
          { select: () => ({ filters: { query: true } }) },
        ),
      );
    const useStore = createFiltersStore();

    useStore.setState({ filters: { localSort: 'oldest' } });
    expect(url()).toBe('/?filters=.');

    expect(createFiltersStore().getState().filters).toEqual({
      localSort: 'newest',
    });
  });

  it('a link passing only fields select leaves out keeps the synced ones', async () => {
    const useStore = create<{
      filters: { shown?: string; localSort: string };
    }>()(
      querystring(() => ({ filters: { shown: 'open', localSort: 'oldest' } }), {
        select: () => ({ filters: { shown: true } }),
      }),
    );
    const unsubscribe = follow(useStore);

    const href = useStore.href('/report', { filters: { localSort: 'newest' } });
    window.history.pushState({}, '', href);
    await settle();
    unsubscribe();

    expect(href).toBe('/report');
    expect(useStore.getState().filters.shown).toBe('open');
    expect(url()).toBe('/report');
  });

  it('leaves out a key that select excludes on that page', () => {
    const useStore = createNavStore({
      select: pathname => ({ count: pathname === '/b', other: true }),
    });

    expect(useStore.href('/home', { count: 7 })).toBe('/home');
    expect(decodeURIComponent(useStore.href('/b', { count: 7 }))).toBe(
      '/b?count=:7',
    );
  });

  it('keeps a # and a & in a json value, through a link, a write and a reload', async () => {
    for (const options of [{ format: json }, { key: 'state', format: json }]) {
      for (const status of ['C#', 'R&D']) {
        window.history.replaceState({}, '', '/');
        const linked = createNavStore(options);
        const unsubscribe = follow(linked);
        window.history.pushState({}, '', linked.href('/b', { status }));
        await settle();
        unsubscribe();
        expect(linked.getState().status).toBe(status);

        window.history.replaceState({}, '', '/');
        createNavStore(options).setState({ status });
        expect(createNavStore(options).getState().status).toBe(status);
      }
    }
  });

  it('encodes the # a custom format leaves in a value, like the store writes it', async () => {
    // Escapes only the & that would end the param.
    const format = {
      stringify: (state: object) => JSON.stringify(state).replace(/&/g, '%26'),
      parse: (value: string) => JSON.parse(decodeURIComponent(value)),
    };
    const useStore = createNavStore({ key: 'state', format });
    const unsubscribe = follow(useStore);

    window.history.pushState({}, '', useStore.href('/b', { status: 'R&D #1' }));
    await settle();
    unsubscribe();

    expect(useStore.getState().status).toBe('R&D #1');
  });

  it('works in standalone and namespaced mode, with a prefix', () => {
    const standalone = createNavStore({ prefix: 'a_' });
    expect(decodeURIComponent(standalone.href('/b', { count: 2 }))).toBe(
      '/b?a_count=:2',
    );

    const namespaced = createNavStore({ key: 'state' });
    expect(namespaced.href('/b')).toBe('/b');
    expect(namespaced.href('/b', { count: 2 })).toBe('/b?state=count:2');

    const prefixed = createNavStore({ key: 'state', prefix: 'a_' });
    expect(prefixed.href('/b', { count: 2 })).toBe('/b?a_state=count:2');

    const questioned = createNavStore({ key: '?state' });
    expect(questioned.href('/b', { count: 2 })).toBe('/b??state=count:2');
  });
});
