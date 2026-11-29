import {
  isEmpty,
  isEqual,
  isObjectLike,
  isPlainObject,
  mergeWith,
} from 'lodash-es';
import { alikeIn, compact, navigationChanges } from './changes.js';
import { getOwn, hasOwn, setOwn } from './own.js';
import type { QueryEnvelope } from './query.js';

// A partial state leaves out an object none of whose fields are selected, unless it is empty.
const translateSelectionToState = <T>(
  selection: object,
  state: T,
  mode: 'full' | 'partial',
) => {
  if (typeof state !== 'object' || !state) {
    return {};
  }
  return Object.keys(selection).reduce((acc, key) => {
    // An own field, or a field of the state's class under a name plain objects don't inherit.
    const isField =
      hasOwn(state, key) || (key in state && !(key in Object.prototype));
    if (!isField) {
      return acc;
    }
    const value = selection[key];
    if (typeof value === 'boolean') {
      if (value) {
        acc[key] = state[key];
      }
    } else {
      const selected = translateSelectionToState(value, state[key], mode);
      if (mode === 'full' || !isEmpty(selected) || isEqual(state[key], {})) {
        acc[key] = selected;
      }
    }
    return acc;
  }, {} as T);
};

// A function, or a plain object holding one in its plain-object fields at any depth; arrays and class instances aren't searched, and an object it already saw, as in a cycle, holds none.
const holdsFunction = (value: unknown, seen = new Set<unknown>()): boolean => {
  if (typeof value === 'function') return true;
  if (!isPlainObject(value) || seen.has(value)) return false;
  seen.add(value);
  return Object.values(value as object).some(v => holdsFunction(v, seen));
};

// The object without the fields a selection syncs; its other fields and its actions stay.
const clearSelected = (state: object, selection: object) => {
  const cleared = { ...state };
  for (const [key, selected] of Object.entries(selection)) {
    if (!hasOwn(cleared, key)) continue;
    if (isPlainObject(selected)) {
      if (isPlainObject(cleared[key])) {
        cleared[key] = clearSelected(cleared[key], selected);
      }
    } else if (selected && !holdsFunction(cleared[key])) {
      delete cleared[key];
    }
  }
  return cleared;
};

type Instances = 'merge' | 'keep' | 'read';

type MergeOptions = {
  instances: Instances;
  inPlace?: Set<string>;
  delta?: boolean;
  syncUndefined?: boolean;
};

// URL state replaces what it carries; a plain object merges key by key. The selection is the one of the URL's pathname, or true where all of it is selected.
// A class instance is merged into itself at creation ('merge'), left as it is by a navigation unless it is the state ('keep'),
// and read as a plain object of its own fields for a link ('read'). inPlace collects the top-level keys under which a class instance was written into.
// With delta, the result holds only the fields urlState carries, as the state would hold them.
const mergeUrlState = (
  state: object,
  urlState: object,
  selection: Record<string, any> | true,
  { instances, inPlace, delta = false, syncUndefined = false }: MergeOptions,
) => {
  // Each URL object being merged and its result, so a cycle in the URL state becomes the same cycle; an object met again in another place is merged there too.
  const merges = new Map<object, object>();
  // keys is listed once per object: listing the keys of a large object walks all of them.
  const merge = (
    state: object,
    urlState: object,
    selection: Record<string, any> | true,
    keys: string[],
    top?: string,
  ) => {
    const copied = isPlainObject(state) || instances === 'read';
    const merged: Record<string, any> = delta
      ? {}
      : copied
        ? { ...state }
        : state;
    const write = (key: string, value: unknown) => {
      if (!copied) inPlace?.add(top ?? key);
      setOwn(merged, key, value);
    };
    merges.set(urlState, merged);
    for (const key of keys) {
      // A __proto__ key would set the prototype of the copy zustand's setState makes.
      if (key === '__proto__') continue;
      const value = urlState[key];
      if (value === undefined && !syncUndefined) continue;
      const current = getOwn(
        (delta ? state : merged) as Record<string, any>,
        key,
      );
      const selected = selection === true ? true : getOwn(selection, key);
      const valueKeys = isPlainObject(value) ? Object.keys(value) : undefined;
      const isEmptyObject = valueKeys?.length === 0;
      // An empty object over an object whose fields select syncs only some of clears just those.
      if (isEmptyObject && isPlainObject(current) && isPlainObject(selected)) {
        write(key, clearSelected(current, selected));
        continue;
      }
      // A URL never replaces a function, like an action, nor a plain object holding one (see holdsFunction) with anything but a non-empty plain object.
      if (
        typeof current === 'function' ||
        ((valueKeys === undefined || isEmptyObject) && holdsFunction(current))
      )
        continue;
      if (valueKeys === undefined) {
        write(key, value);
        continue;
      }
      if (merges.has(value)) {
        write(key, merges.get(value));
        continue;
      }
      // A plain object merges into the object it lands on, or into a new one, so no two stores share the URL's object.
      const into =
        isObjectLike(current) &&
        !Array.isArray(current) &&
        !(isEmptyObject && isPlainObject(current))
          ? current
          : {};
      if (instances === 'keep' && !isPlainObject(into)) continue;
      const fields = merge(
        into,
        value,
        isPlainObject(selected) ? selected : true,
        valueKeys,
        top ?? key,
      );
      // An object none of whose fields is applied carries nothing, unless it is empty.
      if (delta && isEmpty(fields) && !isEmptyObject) continue;
      write(key, fields);
    }
    merges.delete(urlState);
    return merged;
  };
  return merge(state, urlState, selection, Object.keys(urlState));
};

const withDefaults = (state, partial) =>
  mergeWith({}, state, partial, (_objValue, srcValue) => {
    if (Array.isArray(srcValue)) {
      return srcValue;
    }
    return undefined;
  });

export type StateOptions = {
  select?: (pathname: string) => object;
  map?: {
    to: (state: object, pathname: string) => object;
    from: (urlState: object, pathname: string) => object;
  };
  syncNull: boolean;
  syncUndefined: boolean;
};

export type StatePolicy = ReturnType<typeof createStatePolicy>;

// One store's sync policy: the fields it syncs in URL shape, the states it compares with, and how a URL or a link applies to a state.
export const createStatePolicy = (
  envelope: QueryEnvelope,
  { select, map, syncNull, syncUndefined }: StateOptions,
) => {
  // A parsed key the state lacks is the store's own only in its namespace, under its prefix or in its select.
  const ownsNewKeys = envelope.scoped || Boolean(select);

  const getSelectedState = (
    state,
    pathname,
    mode: 'full' | 'partial' = 'full',
  ) => {
    if (select) {
      return translateSelectionToState(select(pathname), state, mode);
    }
    return state ?? {};
  };

  // The selected state in URL shape for a pathname.
  const urlStateOf = (state, pathname: string): object => {
    const selected = getSelectedState(state, pathname);
    return map ? map.to(selected, pathname) : selected;
  };

  let initialState;

  // The initial state in URL shape: the parse hints, and what the store leaves out of the URL it writes.
  const urlDefaults = (pathname: string): object =>
    urlStateOf(initialState, pathname);

  // The URL state the format reads from this store's params in a search, with the pathname's defaults as type hints; null when there are none or the one param can't be read.
  const readUrlState = (search: string, pathname: string) =>
    envelope.readUrlState(search, urlDefaults(pathname));

  // The state with a store-shaped state applied, as a navigation or the store's creation applies a URL.
  const applyState = (
    state,
    storeState,
    pathname: string,
    options: MergeOptions,
  ) =>
    mergeUrlState(
      state,
      getSelectedState(storeState, pathname, 'partial'),
      select ? select(pathname) : true,
      { syncUndefined, ...options },
    );

  // The URL keys under which a URL was written into a class instance, at creation or into the state by a navigation: their value from before is gone, so they never count as unchanged.
  let urlSetKeys: string[] = [];

  const initialize = <T>(
    url: URL,
    state: T,
    instances: 'merge' | 'keep',
  ): T => {
    try {
      const stateFromUrl = readUrlState(url.search, url.pathname);
      if (!stateFromUrl) {
        return state;
      }
      // stateFromUrl is in URL shape — map.from converts it back to store shape
      const storeState = map
        ? map.from(stateFromUrl, url.pathname)
        : stateFromUrl;
      const inPlace = new Set<string>();
      const merged = applyState(state, storeState, url.pathname, {
        instances,
        inPlace,
      });
      // With a map the URL keys behind an instance aren't known, so all the URL's keys count.
      if (inPlace.size > 0) {
        urlSetKeys = Array.from(
          new Set([
            ...urlSetKeys,
            ...(map ? Object.keys(stateFromUrl) : Array.from(inPlace)),
          ]),
        );
      }
      return merged as T;
    } catch (error) {
      console.error('[initialize] error:', error);
      return state;
    }
  };

  // What the store starts with on a URL that carries none of its params, except inside a class instance a URL wrote into (urlSetKeys).
  let startState;

  // The search of a link to a URL state: the fields the sync policy writes, encoded like the store's own write, so a # in a value stays in the query.
  const writeLinkSearch = (urlState: object): string =>
    envelope.writeLinkUrl(
      compact(urlState, {}, syncNull, syncUndefined, Object.keys(urlState)),
    );

  const setDefaults = partial => {
    initialState = withDefaults(initialState, partial);
  };

  // A setDefaults call inside the initializer applies to the state it returns.
  const recordStart = <T>(state: T): T => {
    startState = state;
    initialState = initialState ? withDefaults(state, initialState) : state;
    return state;
  };

  // The state with the URL applied, as the store's creation applies it.
  const hydrate = <T>(url: URL, state: T): T => initialize(url, state, 'merge');

  // What a navigation to address sets in current, or undefined when nothing; the delta reads the pathname again, after the URL applied.
  const applyNavigation = (
    current: Record<string, unknown>,
    address: { href: string; pathname: string },
  ) => {
    const next = initialize(new URL(address.href), current, 'keep');
    const pathname = address.pathname;
    const changed = navigationChanges(current, next, {
      ownsNewKeys,
      project: state => urlStateOf(state, pathname),
      write: writeLinkSearch,
    });
    return isEmpty(changed) ? undefined : changed;
  };

  // The search with this store's params rewritten for state.
  const rewriteAddressSearch = (search: string, state, pathname: string) => {
    const stateForUrl = urlStateOf(state, pathname);
    const defaults = urlDefaults(pathname);
    const compacted = compact(
      stateForUrl,
      defaults,
      syncNull,
      syncUndefined,
      urlSetKeys,
      alikeIn(() => stateForUrl, defaults, writeLinkSearch),
    );
    return envelope.rewriteAddressSearch(search, stateForUrl, compacted);
  };

  // Notes the params state writes, so a later rewrite removes those it no longer writes.
  const seedOwnedKeys = (state, pathname: string) =>
    envelope.seedOwnedKeys(urlStateOf(state, pathname));

  // The state after a store at base follows a link carrying passed; a class instance reads as its own fields, so none is written into.
  // A map gets a passed undefined, which it may write as a value; the URL it returns follows syncUndefined.
  const followLink = (
    base: object,
    passed: object,
    pathname: string,
    delta: boolean,
  ) =>
    applyState(base, passed, pathname, {
      instances: 'read',
      delta,
      syncUndefined: Boolean(map) || syncUndefined,
    });

  // The store-shaped state a store reads from a link's search; null when a namespaced reader rejects its one param.
  const readLink = (search: string, pathname: string): object | null => {
    const urlState = readUrlState(search, pathname);
    if (!urlState && !envelope.standalone && search) return null;
    // A map.from that returns nothing lands as no fields, as {} does.
    return urlState
      ? ((map ? map.from(urlState, pathname) : urlState) ?? {})
      : {};
  };

  // Where the clicking store lands on a link's state: as a navigation applies a URL, on a copy.
  const landClick = (base: object, linkState: object, pathname: string) =>
    applyState({ ...base }, linkState, pathname, { instances: 'keep' });

  // Where a new tab at base lands on a link's state: as its creation applies a URL, without writing into an instance.
  const landNewTab = (base: object, linkState: object, pathname: string) =>
    applyState(base, linkState, pathname, { instances: 'read' });

  return {
    mapped: Boolean(map),
    get startState(): object | undefined {
      return startState;
    },
    get urlSetKeys() {
      return urlSetKeys;
    },
    urlStateOf,
    writeLinkSearch,
    setDefaults,
    recordStart,
    hydrate,
    applyNavigation,
    rewriteAddressSearch,
    seedOwnedKeys,
    followLink,
    readLink,
    landClick,
    landNewTab,
  };
};
