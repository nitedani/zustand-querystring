import { afterEach } from 'vitest';
import { cleanup, render } from 'vitest-browser-react';
import { create, type StoreApi } from 'zustand';
import { querystring } from './middleware.js';
import type { QueryStringOptions } from './middleware.js';

export interface NavState {
  count: number;
  other: number;
  status: string;
  search?: string;
  filters: { tags: string[]; sort: string };
  setCount: (count: number) => void;
}

export function createNavStore(options: QueryStringOptions<NavState> = {}) {
  return create<NavState>()(
    querystring(
      set => ({
        count: 0,
        other: 0,
        status: 'all',
        filters: { tags: [], sort: 'name' },
        setCount: count => set({ count }),
      }),
      options,
    ),
  );
}

const unsubscribes: (() => void)[] = [];

// Ends each test's subscriptions and renders with it, so no store follows the URL into the next test.
afterEach(async () => {
  unsubscribes.splice(0).forEach(unsubscribe => unsubscribe());
  await cleanup();
});

// A store follows the URL while something is subscribed to it.
export function subscribe(useStore: ReturnType<typeof createNavStore>) {
  function Count() {
    useStore(state => state.count);
    return null;
  }
  return render(<Count />);
}

// Subscribes until the returned function is called or the test ends.
export function follow<T>(
  store: Pick<StoreApi<T>, 'subscribe'>,
  listener: (state: T, previous: T) => void = () => {},
) {
  const unsubscribe = store.subscribe(listener);
  unsubscribes.push(unsubscribe);
  return unsubscribe;
}

export const url = () =>
  window.location.pathname + decodeURIComponent(window.location.search);
// The store writes 100ms after it reads a navigation.
export const settle = () => new Promise(r => setTimeout(r, 200));
