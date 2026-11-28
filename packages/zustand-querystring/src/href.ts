import { isEmpty } from 'lodash-es';
import { alikeIn, diff, pickFields, sameData } from './changes.js';
import { hasOwn, pickOwn } from './own.js';
import type { StatePolicy } from './state.js';

// store.href for a store with this policy, whose current state get returns.
export const createHref =
  (policy: StatePolicy, get: () => unknown) =>
  (pathname: string, passed: object = {}): string => {
    // Inside the initializer there is no state yet, so a link starts from none.
    const live = (get() ?? {}) as object;
    const start = policy.startState ?? live;
    // Without a map the store reads a plain object field by field, so only the passed fields can reach the link; a map reads a URL key whole.
    const byField = !policy.mapped;
    // The state after a store at base follows the link.
    const follow = (base: object, delta = byField) =>
      policy.followLink(base, passed, pathname, delta);
    // The search written for each URL state this link compares or writes.
    const searches = new Map<object, string>();
    const written = (urlState: object) => {
      let search = searches.get(urlState);
      if (search === undefined)
        searches.set(urlState, (search = policy.writeLinkSearch(urlState)));
      return search;
    };
    // user decision 2026-11-25: a passed default is written only when the live value differs (keeps links short; a click still clears)
    // user decision 2026-11-27: the link rules stay exact through a map that returns class instances, at the cost of extra writes per link
    // What a store at base sees change in its URL state when following the link takes it to followed, whose URL state is next.
    const changes = (base: object, followed: object, next: () => object) => {
      // A state whose fields all stay alike projects alike, so it changes nothing.
      if (
        Object.keys(followed).every(
          key =>
            hasOwn(base, key) &&
            sameData(followed[key], base[key], () => false),
        )
      )
        return {};
      const known = policy.urlStateOf(base, pathname);
      const urlState = next();
      // An opaque value is compared in the follower's whole URL state.
      let whole: object | undefined;
      return diff(
        urlState,
        known,
        byField,
        alikeIn(
          () =>
            (whole ??= byField
              ? policy.urlStateOf(follow(base, false), pathname)
              : urlState),
          known,
          written,
        ),
      );
    };
    const clicked = follow(live);
    let values: object | undefined;
    // The click's URL state, which a new tab shares when it follows the link to the same state.
    const clickedUrlState = () =>
      (values ??= policy.urlStateOf(clicked, pathname));
    // Each store that can follow the link, and the state it follows to.
    const followers = [[live, clicked]];
    if (start !== live) followers.push([start, follow(start)]);
    // What each of them sees change; following to the click's state, a new tab compares the click's URL state.
    const changed = followers.map(([base, followed]) =>
      followed === clicked ||
      (!byField && sameData(followed, clicked, () => false))
        ? changes(base, clicked, clickedUrlState)
        : changes(base, followed, () => policy.urlStateOf(followed, pathname)),
    );
    // A key a URL set inside a class instance is written whenever it is passed.
    if (byField)
      changed.push(
        pickOwn(passed, (_value, key) => policy.urlSetKeys.includes(key)),
      );
    // Written with the click's values: a map packing fields into one param keeps those not passed.
    const link = changed.every(isEmpty)
      ? {}
      : pickFields(clickedUrlState(), changed);
    // pickFields returns the click's URL state itself when the link holds all of it: such a link is not read again.
    if (byField || isEmpty(link) || link === clickedUrlState())
      return pathname + written(link);
    // The link with the click's other keys it needs: a map's reader may need another param to read it, or read it as more than it says, so it is read as a store reads it.
    const withCompanions = (link: object): object => {
      // Two store states alike: deep-equal data, and for two distinct values of which one is opaque, the same search written.
      const sameState = (a: object, b: object) => {
        let opaque = false;
        return (
          sameData(a, b, () => (opaque = true)) &&
          (!opaque ||
            policy.writeLinkSearch(policy.urlStateOf(a, pathname)) ===
              policy.writeLinkSearch(policy.urlStateOf(b, pathname)))
        );
      };
      type Check = {
        rejected: boolean;
        live: boolean;
        exact: number;
        passed: number;
      };
      const unread: Check = {
        rejected: true,
        live: false,
        exact: 0,
        passed: 0,
      };
      // How stores read a search: rejected by the format or map.from; live when the clicking store lands where it follows to; exact, the followers that do; passed, those too that land where the link changes nothing more.
      const read = (search: string): Check => {
        try {
          const storeState = policy.readLink(search, pathname);
          // A namespaced reader that rejects its one param reads as none.
          if (storeState === null) return unread;
          const result = { rejected: false, live: false, exact: 0, passed: 0 };
          // The clicking store follows as a navigation applies a URL; a new tab as its creation does.
          followers.forEach(([base, target], i) => {
            const landed = i
              ? policy.landNewTab(base, storeState, pathname)
              : policy.landClick(base, storeState, pathname);
            const isExact = sameState(landed, target);
            if (i === 0) result.live = isExact;
            if (isExact) result.exact++;
            if (isExact || (i > 0 && sameState(follow(landed), landed)))
              result.passed++;
          });
          return result;
        } catch {
          return unread;
        }
      };
      // How stores read a URL state's link, read once per search.
      const checks = new Map<string, Check>();
      const check = (urlState: object): Check => {
        try {
          const search = written(urlState);
          let result = checks.get(search);
          if (!result) checks.set(search, (result = read(search)));
          return result;
        } catch {
          return unread;
        }
      };
      const complete = (c: Check) => c.live && c.passed === followers.length;
      if (complete(check(link))) return link;
      // Read first, then the store that clicks landing where it follows to, then the followers that pass, then those that land exactly.
      const rank = (c: Check) =>
        [!c.rejected, c.live, c.passed, c.exact].map(Number);
      const better = (a: Check, b: Check) => {
        const [x, y] = [rank(a), rank(b)];
        const i = x.findIndex((value, i) => value !== y[i]);
        return i >= 0 && x[i] > y[i];
      };
      // A map may read a value through another param: the link then also takes some of the click's other keys.
      const full = clickedUrlState();
      const others = Object.keys(full).filter(key => !hasOwn(link, key));
      const plus = (keys: string[]) =>
        pickOwn(full, (_value, key) => hasOwn(link, key) || keys.includes(key));
      // Keys of the pool that with the link land better than a link that checks as than does: all of them or, when a pool of 3 to 8 lands no better whole, the best of them without one, narrowed by halves; none when neither lands better.
      const findCompanions = (pool: string[], than: Check): string[] => {
        if (!pool.length) return [];
        let keys = pool;
        let goal = check(plus(pool));
        if (!better(goal, than)) {
          if (pool.length <= 2 || pool.length > 8) return [];
          let found: string[] | undefined;
          for (let i = 0; i < pool.length && !(found && complete(goal)); i++) {
            const without = pool.filter((_, j) => j !== i);
            const result = check(plus(without));
            if (better(result, found ? goal : than)) {
              found = without;
              goal = result;
            }
          }
          if (!found) return [];
          keys = found;
        }
        // By halves (QuickXplain): the candidates that with keep land as well as goal, where more keys never land a link worse.
        const shrink = (keep: string[], candidates: string[]): string[] => {
          if (keep.length && !better(goal, check(plus(keep)))) return [];
          if (candidates.length === 1) return candidates;
          const mid = candidates.length >> 1;
          const left = candidates.slice(0, mid);
          const needRight = shrink([...keep, ...left], candidates.slice(mid));
          const needLeft = shrink([...keep, ...needRight], left);
          return [...needLeft, ...needRight];
        };
        return shrink([], keys);
      };
      // The click's other keys a new tab doesn't start with: the current view.
      const viewOf = (startUrl: object) =>
        Object.keys(
          diff(
            full,
            startUrl,
            false,
            alikeIn(() => full, startUrl, written),
          ),
        ).filter(key => !hasOwn(link, key));
      const view =
        start === live ? [] : viewOf(policy.urlStateOf(start, pathname));
      // The view's keys first; a link the reader reads may take any of the click's other keys, a rejected one never a key every follower already has.
      const pools = check(link).rejected ? [view] : [view, others];
      // Up to 8 keys of each pool are each tried alone first, which costs about the reads halving does: one key that lands the link is found, whatever the reader makes of combinations.
      for (const pool of pools)
        if (pool.length <= 8) {
          const one = pool.find(key => complete(check(plus([key]))));
          if (one !== undefined) return plus([one]);
        }
      let best = link;
      for (const pool of pools) {
        if (complete(check(best))) break;
        const candidate = plus(findCompanions(pool, check(best)));
        if (better(check(candidate), check(best))) best = candidate;
      }
      return best;
    };
    return pathname + written(withCompanions(link));
  };
