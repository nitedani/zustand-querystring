import {
  isDate,
  isEmpty,
  isEqualWith,
  isMap,
  isObjectLike,
  isPlainObject,
  isRegExp,
  isSet,
  isTypedArray,
} from 'lodash-es';
import { getOwn, hasOwn, pickOwn, setOwn } from './own.js';

// The fields of source that any of the masks holds, down to where one of them holds a whole value; source itself when that is all of it.
export const pickFields = (source: object, masks: object[]): object => {
  const picked = {};
  let all = true;
  for (const key of Object.keys(source)) {
    const fields = masks.filter(m => hasOwn(m, key)).map(m => m[key] as object);
    if (!fields.length) {
      all = false;
      continue;
    }
    const value =
      isPlainObject(source[key]) &&
      fields.every(f => isPlainObject(f) && !isEmpty(f))
        ? pickFields(source[key], fields)
        : source[key];
    if (value !== source[key]) all = false;
    setOwn(picked, key, value);
  }
  return all ? source : picked;
};

// A value whose class can hold state that deep equality doesn't see: an instance of a user class, or of a subclass of a built-in one.
const isOpaque = (value: unknown) => {
  if (!isObjectLike(value)) return false;
  let depth = 0;
  for (let p = Object.getPrototypeOf(value); p; p = Object.getPrototypeOf(p))
    depth++;
  // A built-in's own instances have this many prototypes, in any realm.
  const builtIn = isTypedArray(value)
    ? 3
    : Array.isArray(value) ||
        isDate(value) ||
        isRegExp(value) ||
        isMap(value) ||
        isSet(value)
      ? 2
      : 1;
  return depth > builtIn;
};

// Deep equality of data. For two distinct values of which one is opaque, opaque() decides, or their visible data when it returns undefined.
export const sameData = (
  a: unknown,
  b: unknown,
  opaque: () => boolean | undefined,
) =>
  isEqualWith(a, b, (x, y) =>
    x !== y && (isOpaque(x) || isOpaque(y)) ? opaque() : undefined,
  );

// The items that can be swapped together without a change, as same tells: all of them, or each that still can after the ones before it.
const unseen = <T>(items: T[], same: (swapped: T[]) => boolean): T[] => {
  if (items.length > 1 && same(items)) return items;
  const kept: T[] = [];
  for (const item of items) if (same([...kept, item])) kept.push(item);
  return kept;
};

// Tells which of the paths hold the same value, as the store's writer does.
export type Alike = (paths: string[][]) => string[][];

// Whether two values are the same data. Two distinct values of which one is opaque are told apart by the store's writer: their path is noted in met and they count as another value until it tells.
// With visible, the writer is asked only where their visible data are alike; without met, their visible data decide.
const sameField = (
  value: unknown,
  before: unknown,
  path: string[],
  met: string[][] | undefined,
  visible: boolean,
) => {
  let opaque = false;
  const same = sameData(value, before, () => {
    opaque = true;
    return visible ? undefined : true;
  });
  if (same && opaque && met) met.push(path);
  return same && !(opaque && met);
};

// Leaves out of changed the paths, of those noted in met, that alike tells hold the same value.
const withoutAlike = (changed: object, met: string[][], alike?: Alike) => {
  if (alike && met.length)
    for (const path of alike(met)) deleteIn(changed, path);
  return changed;
};

// What the address bar writes of a state: the fields that differ from the initial state's, as the sync policy writes them.
export const compact = (
  newState: object,
  initialState: object,
  syncNull = false,
  syncUndefined = false,
  // Keys kept even at their initial value; nothing inside them is compared.
  forced: string[] = [],
  alike?: Alike,
) => {
  const met: string[][] = [];
  // Each object of newState being walked and the one it is compared with, so a cycle ends where it closes.
  const active = new Map<object, object>();
  const walk = (
    newState: object,
    initialState: object,
    forced: string[],
    path: string[],
  ) => {
    const output = {};
    Object.keys(newState).forEach(key => {
      const newValue = newState[key];
      const initialValue = initialState[key];
      const isForced = forced.includes(key);
      const noted = met.length;

      if (
        typeof newValue !== 'function' &&
        (isForced ||
          !sameField(
            newValue,
            initialValue,
            [...path, key],
            alike && met,
            true,
          )) &&
        (syncNull || newValue !== null) &&
        (syncUndefined || newValue !== undefined)
      ) {
        const isPlain =
          typeof newValue === 'object' &&
          newValue !== null &&
          !Array.isArray(newValue) &&
          newValue.constructor === Object;

        if (isPlain && isForced) {
          if (active.has(newValue)) {
            output[key] = newValue;
            return;
          }
          active.set(newValue, {});
          const fields = walk(newValue, {}, Object.keys(newValue), [
            ...path,
            key,
          ]);
          active.delete(newValue);
          // An object none of whose fields is written is left out too, unless it is empty.
          if (!isEmpty(fields) || isEmpty(newValue)) {
            output[key] = fields;
          }
        } else if (
          isPlain &&
          initialValue &&
          typeof initialValue === 'object'
        ) {
          // Its fields note their own paths, so met holds no path inside another.
          met.length = noted;
          if (active.has(newValue)) {
            // The same pair is compared further out; another pair is written whole.
            if (active.get(newValue) !== initialValue) output[key] = newValue;
            return;
          }
          active.set(newValue, initialValue);
          const fields = walk(newValue, initialValue, [], [...path, key]);
          active.delete(newValue);
          // An empty object over a non-empty default is kept, so a cleared filter stays cleared.
          if (!isEmpty(fields) || isEmpty(newValue)) {
            output[key] = fields;
          }
        } else {
          output[key] = newValue;
        }
      }
    });
    return output;
  };
  return withoutAlike(walk(newState, initialState, forced, []), met, alike);
};

// The fields of next that prev lacks or holds another value for: with deep, down to the fields of a plain object.
export const diff = (
  next: object,
  prev: object,
  deep: boolean,
  alike: Alike,
) => {
  const met: string[][] = [];
  const walk = (next: object, prev: object, path: string[]) => {
    const changed = {};
    for (const key of Object.keys(next)) {
      const value = next[key];
      const before = prev[key];
      const has = before !== undefined || hasOwn(prev, key);
      if (has && Object.is(value, before)) continue;
      if (
        deep &&
        isPlainObject(value) &&
        !isEmpty(value) &&
        isObjectLike(before) &&
        !Array.isArray(before)
      ) {
        const fields = walk(value, before, [...path, key]);
        if (!isEmpty(fields)) setOwn(changed, key, fields);
      } else if (
        !has ||
        !sameField(value, before, [...path, key], met, false)
      ) {
        setOwn(changed, key, value);
      }
    }
    return changed;
  };
  return withoutAlike(walk(next, prev, []), met, alike);
};

// The value at a path of own keys, or undefined where the path leaves the objects.
const getIn = (state: unknown, path: string[]) =>
  path.reduce<unknown>(
    (value, key) =>
      isObjectLike(value)
        ? getOwn(value as Record<string, unknown>, key)
        : undefined,
    state,
  );

// A copy of state with value at a path of own keys, copying the objects along it.
const setIn = (
  state: Record<string, any>,
  [key, ...rest]: string[],
  value: unknown,
): object => {
  const copy = { ...state };
  setOwn(
    copy,
    key,
    rest.length ? setIn(getOwn(state, key), rest, value) : value,
  );
  return copy;
};

// Deletes the field at a path of own keys, and each object that leaves empty.
const deleteIn = (state: Record<string, any>, [key, ...rest]: string[]) => {
  const inner = getOwn(state, key);
  if (rest.length) deleteIn(inner, rest);
  if (!rest.length || isEmpty(inner)) delete state[key];
};

// Tells the paths, of those where whole and prev hold two distinct values of which one is opaque, at which prev's value writes the same search.
export const alikeIn =
  (
    whole: () => object,
    prev: object,
    write: (state: object) => string,
  ): Alike =>
  paths => {
    let search: string | undefined;
    return unseen(paths, swapped => {
      try {
        return (
          write(
            swapped.reduce(
              (state, path) => setIn(state, path, getIn(prev, path)),
              whole(),
            ),
          ) === (search ??= write(whole()))
        );
      } catch {
        return false;
      }
    });
  };

// What a navigation to next sets in current: only changed keys, and keys current lacks when ownsNewKeys, so the others keep their references; an opaque value whose visible data stay alike is kept when the store writes the same URL with it.
// project gives a state's URL state, and write the search the store writes for a URL state.
export const navigationChanges = (
  current: Record<string, unknown>,
  next: object,
  {
    ownsNewKeys,
    project,
    write,
  }: {
    ownsNewKeys: boolean;
    project: (state: object) => object;
    write: (urlState: object) => string;
  },
) => {
  const met: string[][] = [];
  const changed = pickOwn(next, (value, key) =>
    hasOwn(current, key)
      ? !sameField(value, current[key], [key], met, true)
      : ownsNewKeys,
  );
  let whole: object | undefined;
  // A key the URL state is the same without, like one map.from derives, can't be compared by the URL: it is set. A writer that throws without the key writes it.
  const reachesUrl = ([key]: string[]) => {
    try {
      return !sameData(
        project(pickOwn(next, (_value, name) => name !== key)),
        (whole ??= project(next)),
        () => undefined,
      );
    } catch {
      return true;
    }
  };
  return withoutAlike(
    changed,
    met.filter(reachesUrl),
    alikeIn(
      () => next,
      current,
      state => write(project(state)),
    ),
  );
};
