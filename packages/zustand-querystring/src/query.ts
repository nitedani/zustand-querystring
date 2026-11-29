import type { QueryStringFormat, QueryStringParams } from './format/types.js';
import { getOwn, setOwn } from './own.js';

// The params of a search in order, as raw text; a param without a value has none.
const splitSearch = (search: string) =>
  search
    .slice(search.startsWith('?') ? 1 : 0)
    .split('&')
    .filter(Boolean)
    .map(param => {
      const eqIndex = param.indexOf('=');
      return eqIndex === -1
        ? { param, key: param }
        : {
            param,
            key: param.slice(0, eqIndex),
            value: param.slice(eqIndex + 1),
          };
    });

const parseSearchString = (search: string): QueryStringParams => {
  const result: QueryStringParams = {};

  splitSearch(search).forEach(({ key, value }) => {
    if (value === undefined) return;
    const values = getOwn(result, key);
    if (values) values.push(value);
    else setOwn(result, key, [value]);
  });

  return result;
};

// Writes the params into a search: an owned param takes its next value in place, or is removed; others stay as they are.
const rewriteSearch = (
  search: string,
  owned: Set<string>,
  params: QueryStringParams,
) => {
  const valuesToWrite = new Map(
    Object.entries(params).map(([key, values]) => [key, [...values]]),
  );
  const result: string[] = [];

  splitSearch(search).forEach(({ param, key }) => {
    if (!owned.has(key)) {
      // Not ours - keep as-is
      result.push(param);
      return;
    }

    // Our key - if we have values to write, take one from the front
    const values = valuesToWrite.get(key);
    if (values && values.length > 0) {
      result.push(`${key}=${values.shift()}`);
    }
    // If no more values, skip (removed)
  });

  // Add remaining values at the end in stringify order (new additions)
  valuesToWrite.forEach((values, key) => {
    values.forEach(value => result.push(`${key}=${value}`));
  });

  return result.length ? '?' + result.join('&') : '';
};

export type QueryEnvelope = ReturnType<typeof createQueryEnvelope>;

// The params of a search that one store reads and writes with its format: the one param named prefix + key, or with key false each param under its prefix.
export const createQueryEnvelope = (
  format: QueryStringFormat,
  key: string | false,
  prefix: string,
) => {
  const standalone = key === false;
  // Every param this store reads is its own: the one namespace param, or each param under a prefix.
  const scoped = !standalone || Boolean(prefix);
  const namespaceKey = prefix + key;

  // Track previously managed URL keys so we can remove orphaned params
  // when dynamic state keys disappear (e.g., filters reset from populated to {}).
  let previouslyManagedKeys = new Set<string>();

  // The URL state the format reads from this store's params in a search, with initialState as type hints; null when there are none or the one param can't be read.
  const readUrlState = (search: string, initialState: object) => {
    const params = parseSearchString(search);
    if (standalone) {
      // Standalone mode: filter by prefix and strip it from keys
      let filteredParams = params;
      if (prefix) {
        filteredParams = {};
        for (const [key, values] of Object.entries(params)) {
          if (key.startsWith(prefix)) {
            setOwn(filteredParams, key.slice(prefix.length), values);
          }
        }
      }
      // Format handles all params with initialState for type inference
      const result = format.parseStandalone(filteredParams, { initialState });
      return Object.keys(result).length > 0 ? result : null;
    } else {
      // Namespaced mode: look for prefix + key directly
      const values = getOwn(params, namespaceKey);
      if (values && values.length > 0) {
        try {
          // Namespaced mode always has single value (not repeated keys)
          return format.parse(values[0], { initialState });
        } catch {
          return null;
        }
      }
      return null;
    }
  };

  const toParams = (compacted: object): QueryStringParams => {
    if (standalone) {
      const params: QueryStringParams = {};
      for (const [key, values] of Object.entries(
        format.stringifyStandalone(compacted),
      )) {
        params[prefix + key] = values;
      }
      return params;
    }
    return Object.keys(compacted).length > 0
      ? { [namespaceKey]: [format.stringify(compacted)] }
      : {};
  };

  // The params this store writes for a state in URL shape.
  const ownedKeys = (urlState: object) =>
    new Set(standalone ? Object.keys(toParams(urlState)) : [namespaceKey]);

  // The search of a link that writes the compacted URL state, encoded like the store's own write, so a # in a value stays in the query.
  const writeLinkUrl = (compacted: object): string => {
    const url = new URL('http://localhost');
    url.search = rewriteSearch('', new Set(), toParams(compacted));
    return url.search;
  };

  // Notes the params of a URL state as written, so the next rewrite removes those it no longer writes.
  const seedOwnedKeys = (urlState: object) => {
    previouslyManagedKeys = ownedKeys(urlState);
  };

  // The search with this store's params rewritten to the compacted URL state; the params it wrote for an earlier state and no longer writes are removed.
  const rewriteAddressSearch = (
    search: string,
    urlState: object,
    compacted: object,
  ) => {
    const currentKeys = ownedKeys(urlState);
    // managedKeys = current keys ∪ previously managed keys
    // This ensures that when dynamic keys disappear (e.g., filters: {} → no sub-keys),
    // the old URL params are still recognized as ours and get removed.
    const managedKeys = new Set([...currentKeys, ...previouslyManagedKeys]);
    previouslyManagedKeys = currentKeys;
    return rewriteSearch(search, managedKeys, toParams(compacted));
  };

  return {
    standalone,
    scoped,
    readUrlState,
    writeLinkUrl,
    seedOwnedKeys,
    rewriteAddressSearch,
  };
};
