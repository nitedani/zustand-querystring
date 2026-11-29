import type { StatePolicy } from './state.js';

type SetState = (...args: any[]) => void;

// The methods of a Zustand store that the binding wraps or replaces.
type Store = {
  setState: SetState;
  subscribe: (...args: any[]) => () => void;
  getInitialState: () => unknown;
  __ZUSTAND_QUERYSTRING_INIT__?: boolean;
};

// Creates the store's state with the URL applied, and from then on reads the URL into the store and writes the store into the URL.
export const bindBrowserStore = <T>({
  policy,
  createState,
  set,
  get,
  api,
}: {
  policy: StatePolicy;
  createState: (setState: SetState) => T;
  set: SetState;
  get: () => T;
  api: Store;
}): T => {
  // A change reads a navigation first, so it applies after it, then writes the URL.
  const withUrl =
    (apply: SetState): SetState =>
    (...args) => {
      readUrl();
      apply(...args);
      setQuery();
    };
  const state = createState(withUrl(set));

  const currentUrl = () => location.pathname + location.search;
  // The URL this store last wrote or read; any other URL is a navigation.
  let lastUrl = currentUrl();
  // A read owes a URL write, creation's too; a timer pays it 100ms later while the store has a subscriber.
  let writeOwed = true;
  let writeTimer: ReturnType<typeof setTimeout> | undefined;
  // React may create a store twice and keep one, and unmount it later; only a subscribed store follows the URL.
  let subscribers = 0;
  const armWrite = () => {
    clearTimeout(writeTimer);
    writeTimer = setTimeout(() => {
      readUrl();
      if (subscribers > 0) setQuery();
    }, 100);
  };
  const readUrl = () => {
    if (currentUrl() === lastUrl) return;
    lastUrl = currentUrl();
    writeOwed = true;
    if (subscribers > 0) armWrite();
    const current = get() as Record<string, unknown>;
    const changed = policy.applyNavigation(current, location);
    if (changed) set(changed);
  };

  const setQuery = () => {
    readUrl();
    // Paid before the write, so a write that throws isn't owed again.
    writeOwed = false;
    clearTimeout(writeTimer);
    const url = new URL(window.location.href);
    const previous = url.search;
    url.search = policy.rewriteAddressSearch(url.search, get(), url.pathname);

    if (url.search !== previous) {
      history.replaceState(history.state, '', url);
    }
    lastUrl = currentUrl();
  };

  if (!api.__ZUSTAND_QUERYSTRING_INIT__) {
    api.__ZUSTAND_QUERYSTRING_INIT__ = true;
    let frame = 0;
    const cb = () => {
      // Scheduled before the read, so an unsubscribe during the read cancels it.
      frame = requestAnimationFrame(cb);
      readUrl();
    };
    const originalSubscribe = api.subscribe;
    api.subscribe = (...args) => {
      if (subscribers++ === 0) {
        frame = requestAnimationFrame(cb);
        if (writeOwed) armWrite();
      }
      const unsubscribe = originalSubscribe(...args);
      let subscribed = true;
      return () => {
        if (subscribed && --subscribers === 0) {
          cancelAnimationFrame(frame);
          clearTimeout(writeTimer);
        }
        subscribed = false;
        unsubscribe();
      };
    };
  }
  api.setState = withUrl(api.setState);
  const initialized = policy.hydrate(new URL(window.location.href), state);
  // Seed the owned keys from the initialized (URL-merged) state so that
  // if the user's first action is clearing dynamic keys, they can still be removed.
  policy.seedOwnedKeys(initialized, location.pathname);
  api.getInitialState = () => initialized;
  return initialized;
};
