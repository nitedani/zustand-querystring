import { StateCreator, StoreMutatorIdentifier } from 'zustand/vanilla';
import { marked as markedFormat } from './format/marked.js';
import type {
  QueryStringFormat,
  QueryStringFormatFor,
} from './format/types.js';
import { bindBrowserStore } from './browser.js';
import { createHref } from './href.js';
import { createQueryEnvelope } from './query.js';
import { createStatePolicy, type StateOptions } from './state.js';

export type {
  ParseContext,
  QueryStringFormat,
  QueryStringFormatFor,
  QueryStringFormatNamespaced,
  QueryStringFormatStandalone,
  QueryStringParam,
  QueryStringParams,
} from './format/types.js';

type Write<T, U> = Omit<T, keyof U> & U;

type WithQueryString<S, T> = Write<
  S,
  {
    setDefaults: (partial: Partial<T>) => void;
    /**
     * A URL for `pathname` with the initial state plus the fields of `state` that `select` syncs there. It leaves out the rest of the current state, though a custom `map` can make current values of fields you didn't pass part of the link, in a param value it packs, a param name it derives, or other params the reader needs to decode a value you passed: `href` reads the link as a store would and looks for the params the reader needs in the current state (see the README for its limits).
     * A passed value equal to the initial state is written only when the current value differs.
     * Following the link applies the values in its query. To carry the current view, spread the current state: `href(pathname, { ...state, page: 2 })`.
     */
    href: (pathname: string, state?: Partial<T>) => string;
  }
>;

declare module 'zustand/vanilla' {
  interface StoreMutators<S, A> {
    'zustand-querystring': WithQueryString<
      S,
      S extends { getState: () => infer T } ? T : never
    >;
  }
}

type DeepSelect<T> = T extends object
  ? {
      [P in keyof T]?: DeepSelect<T[P]> | boolean;
    }
  : boolean;

/**
 * Bidirectional mapping between store state and URL state.
 * `to` runs before serialization (store → URL), `from` after deserialization (URL → store).
 * U is inferred from `to`'s return type and flows into `from`'s parameter.
 */
export interface QueryStringMap<S, U extends object = Record<string, unknown>> {
  to: (state: S, pathname: string) => U;
  from: (urlState: U, pathname: string) => Partial<S>;
}

/** Helper to create a typed map — infers both S and U. Annotate `state` in `to` to provide S. */
export function createMap<S, U extends object>(
  map: QueryStringMap<S, U>,
): QueryStringMap<S, U> {
  return map;
}

export interface QueryStringOptions<
  T,
  K extends string | false = string | false,
> {
  url?: string;
  select?: (pathname: string) => DeepSelect<T>;
  key?: K;
  prefix?: string;
  format?: QueryStringFormatFor<K>;
  syncNull?: boolean;
  syncUndefined?: boolean;
  /** Bidirectional mapping between store state shape and URL state shape. */
  map?: QueryStringMap<T>;
}

type QueryString = <
  T,
  Mps extends [StoreMutatorIdentifier, unknown][] = [],
  Mcs extends [StoreMutatorIdentifier, unknown][] = [],
>(
  initializer: StateCreator<T, [...Mps, ['zustand-querystring', never]], Mcs>,
  options?: QueryStringOptions<T>,
) => StateCreator<T, Mps, [['zustand-querystring', never], ...Mcs]>;

type QueryStringImpl = <T>(
  storeInitializer: StateCreator<T, [], []>,
  options?: QueryStringOptions<T>,
) => StateCreator<T, [], []>;

const queryStringImpl: QueryStringImpl = (fn, options?) => (set, get, api) => {
  const defaultedOptions = {
    key: false as string | false,
    prefix: '',
    format: markedFormat as QueryStringFormat,
    syncNull: false,
    syncUndefined: false,
    ...options,
  };

  // Ensure prefix is always a string (handles undefined from spread)
  if (defaultedOptions.prefix === undefined) {
    defaultedOptions.prefix = '';
  }

  // The key picks the methods called: parseStandalone and stringifyStandalone when it is false, parse and stringify otherwise; nothing checks the format has them.
  const format = defaultedOptions.format as QueryStringFormat;
  // Widen to object-level types for internal use — the public API
  // (QueryStringOptions<T, K>) ensures type safety at the call site.
  const policy = createStatePolicy(
    createQueryEnvelope(format, defaultedOptions.key, defaultedOptions.prefix),
    {
      select: defaultedOptions.select as StateOptions['select'],
      map: defaultedOptions.map as QueryStringMap<object, object> | undefined,
      syncNull: defaultedOptions.syncNull,
      syncUndefined: defaultedOptions.syncUndefined,
    },
  );

  // @ts-ignore - typed via StoreMutators augmentation
  api.setDefaults = policy.setDefaults;

  const createState = (setState: typeof set) =>
    policy.recordStart(fn(setState, get, api));

  // @ts-ignore - typed via StoreMutators augmentation
  api.href = createHref(policy, get);

  if (typeof window !== 'undefined') {
    return bindBrowserStore({ policy, createState, set, get, api });
  } else if (defaultedOptions.url) {
    const initialized = policy.hydrate(
      new URL(defaultedOptions.url, 'http://localhost'),
      createState(set),
    );
    api.getInitialState = () => initialized;
    return initialized;
  }

  return createState(set);
};

export const querystring = queryStringImpl as unknown as QueryString;
