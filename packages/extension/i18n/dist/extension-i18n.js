/*!
 * @cdp/extension-i18n 0.9.22
 *   extension for internationalization
 */

(function (global, factory) {
  typeof exports === 'object' && typeof module !== 'undefined' ? factory(exports) :
  typeof define === 'function' && define.amd ? define(['exports'], factory) :
  (global = typeof globalThis !== 'undefined' ? globalThis : global || self, factory((global.CDP = global.CDP || {}, global.CDP.Exension = global.CDP.Exension || {})));
})(this, (function (exports) { 'use strict';

  const isString = (obj) => typeof obj === 'string';

  // http://lea.verou.me/2016/12/resolve-promises-externally-with-this-one-weird-trick/
  const defer = () => {
    let res;
    let rej;

    const promise = new Promise((resolve, reject) => {
      res = resolve;
      rej = reject;
    });

    promise.resolve = res;
    promise.reject = rej;

    return promise;
  };

  const makeString = (object) => {
    if (object == null) return '';
    return String(object);
  };

  // The shape of a language code that i18next accepts from outside (lng, changeLanguage, detectors) unless it is
  // configured; other codes are refused. Not a BCP 47 check: 'en_US', 'zh_Hant_TW', 'sr@latin' and 'de_DE.UTF-8' pass; markup, slashes, spaces,
  // '..', prototype keys and codes over 128 characters do not. Exported for plugins (detectors, backends, middleware).
  const isSafeLanguageCode = (code) =>
    isString(code) &&
    /^[A-Za-z0-9_@.-]{1,128}$/.test(code) &&
    !code.includes('..') &&
    !['__proto__', 'constructor', 'prototype'].includes(code);

  // A plugin declares its calling convention with `callbackApi` (instance or static property):
  // true for callbacks, false for promises (or sync values), undefined to have it guessed from Function.length
  const callbackApiOf = (plugin) => plugin?.callbackApi ?? plugin?.constructor?.callbackApi;

  const copy = (a, s, t) => {
    a.forEach((m) => {
      if (s[m]) t[m] = s[m];
    });
  };

  // We extract out the RegExp definition to improve performance with React Native Android, which has poor RegExp
  // initialization performance
  const lastOfPathSeparatorRegExp = /###/g;

  const cleanKey = (key) =>
    key && key.includes('###') ? key.replace(lastOfPathSeparatorRegExp, '.') : key;

  // only objects (and functions) hold keys: a string, number or boolean below a key ends the path,
  // so setPath keeps the rest flat instead of throwing on the primitive
  const canNotTraverseDeeper = (object) =>
    !object || (typeof object !== 'object' && typeof object !== 'function');

  const getLastOfPath = (object, path, Empty) => {
    const stack = !isString(path) ? path : path.split('.');
    let stackIndex = 0;
    // iterate through the stack, but leave the last item
    while (stackIndex < stack.length - 1) {
      if (canNotTraverseDeeper(object)) return {};

      const key = cleanKey(stack[stackIndex]);
      if (!object[key] && Empty) object[key] = new Empty();
      // prevent prototype pollution
      if (Object.prototype.hasOwnProperty.call(object, key)) {
        object = object[key];
      } else {
        object = {};
      }
      ++stackIndex;
    }

    if (canNotTraverseDeeper(object)) return {};
    return {
      obj: object,
      k: cleanKey(stack[stackIndex]),
    };
  };

  const setPath = (object, path, newValue) => {
    const { obj, k } = getLastOfPath(object, path, Object);
    // an array's length takes no value (`Invalid array length`): such a key stays flat too
    if ((obj !== undefined && !(Array.isArray(obj) && k === 'length')) || path.length === 1) {
      obj[k] = newValue;
      return;
    }

    let e = path[path.length - 1];
    let p = path.slice(0, path.length - 1);
    let last = getLastOfPath(object, p, Object);
    while (last.obj === undefined && p.length) {
      e = `${p[p.length - 1]}.${e}`;
      p = p.slice(0, p.length - 1);
      last = getLastOfPath(object, p, Object);
      if (last?.obj && typeof last.obj[`${last.k}.${e}`] !== 'undefined') {
        last.obj = undefined;
      }
    }
    last.obj[`${last.k}.${e}`] = newValue;
  };

  const pushPath = (object, path, newValue, concat) => {
    const { obj, k } = getLastOfPath(object, path, Object);

    // own keys only: a language code from a request can name an inherited property (`hasOwnProperty`)
    if (!Object.prototype.hasOwnProperty.call(obj, k) || !obj[k]) obj[k] = [];
    obj[k].push(newValue);
  };

  const getPath = (object, path) => {
    const { obj, k } = getLastOfPath(object, path);

    if (!obj) return undefined;
    if (!Object.prototype.hasOwnProperty.call(obj, k)) return undefined;
    return obj[k];
  };

  const getPathWithDefaults = (data, defaultData, key) => {
    const value = getPath(data, key);
    if (value !== undefined) {
      return value;
    }
    // Fallback to default values
    return getPath(defaultData, key);
  };

  const isLeaf = (value) => value === null || typeof value !== 'object' || value instanceof String;

  const deepExtend = (target, source, overwrite) => {
    for (const prop in source) {
      if (prop !== '__proto__' && prop !== 'constructor') {
        if (Object.prototype.hasOwnProperty.call(target, prop)) {
          // If we reached a leaf (string, number, boolean or null) in target or source then replace with source or skip depending on the 'overwrite' switch
          if (isLeaf(target[prop]) || isLeaf(source[prop])) {
            if (overwrite) target[prop] = source[prop];
          } else {
            deepExtend(target[prop], source[prop], overwrite);
          }
        } else {
          target[prop] = source[prop];
        }
      }
    }
    return target;
  };

  const regexEscape = (str) =>
    /* eslint no-useless-escape: 0 */
    str.replace(/[\-\[\]\/\{\}\(\)\*\+\?\.\\\^\$\|]/g, '\\$&');

  const _entityMap = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };

  const escape = (data) => {
    if (isString(data)) {
      return data.replace(/[&<>"']/g, (s) => _entityMap[s]);
    }

    return data;
  };

  /**
   * This is a reusable regular expression cache class. Given a certain maximum number of regular expressions we're
   * allowed to store in the cache, it provides a way to avoid recreating regular expression objects over and over.
   * When it needs to evict something, it evicts the oldest one.
   */
  class RegExpCache {
    constructor(capacity) {
      this.capacity = capacity;
      this.regExpMap = new Map();
      // Since our capacity tends to be fairly small, `.shift()` will be fairly quick despite being O(n). We just use a
      // normal array to keep it simple.
      this.regExpQueue = [];
    }

    getRegExp(pattern) {
      const regExpFromCache = this.regExpMap.get(pattern);
      if (regExpFromCache !== undefined) {
        return regExpFromCache;
      }
      const regExpNew = new RegExp(pattern);
      if (this.regExpQueue.length === this.capacity) {
        this.regExpMap.delete(this.regExpQueue.shift());
      }
      this.regExpMap.set(pattern, regExpNew);
      this.regExpQueue.push(pattern);
      return regExpNew;
    }
  }

  const chars = [' ', ',', '?', '!', ';'];
  // We cache RegExps to improve performance with React Native Android, which has poor RegExp initialization performance.
  // Capacity of 20 should be plenty, as nsSeparator/keySeparator don't tend to vary much across calls.
  const looksLikeObjectPathRegExpCache = new RegExpCache(20);

  const looksLikeObjectPath = (key, nsSeparator, keySeparator) => {
    nsSeparator = nsSeparator || '';
    keySeparator = keySeparator || '';
    const possibleChars = chars.filter((c) => !nsSeparator.includes(c) && !keySeparator.includes(c));
    if (possibleChars.length === 0) return true;
    const r = looksLikeObjectPathRegExpCache.getRegExp(
      `(${possibleChars.map((c) => (c === '?' ? '\\?' : c)).join('|')})`,
    );
    let matched = !r.test(key);
    if (!matched) {
      const ki = key.indexOf(keySeparator);
      if (ki > 0 && !r.test(key.substring(0, ki))) {
        matched = true;
      }
    }
    return matched;
  };

  // deepFind joins up to this many segments of a key into flat keys (see below)
  const MAX_JOINED_SEGMENTS = 100;

  /**
   * Given
   *
   * 1. a top level object obj, and
   * 2. a path to a deeply nested string or object within it
   *
   * Find and return that deeply nested string or object. The caveat is that the keys of objects within the nesting chain
   * may contain period characters. Therefore, we need to DFS and explore all possible keys at each step until we find the
   * deeply nested string or object.
   */
  const deepFind = (obj, path, keySeparator = '.') => {
    if (!obj) return undefined;
    if (obj[path]) {
      if (!Object.prototype.hasOwnProperty.call(obj, path)) return undefined;
      return obj[path];
    }
    // keySeparator: false means flat keys only, there is nothing to split (not even at the text 'false')
    if (!keySeparator) {
      return Object.prototype.hasOwnProperty.call(obj, path) ? obj[path] : undefined;
    }
    const tokens = path.split(keySeparator);
    // Joining segments into flat keys costs segments x length: a key from a request with 100,000
    // segments held t() for seconds. Beyond this, only the whole flat key (also with an empty or 0
    // value, which the check above skips) and the nested path count.
    if (tokens.length > MAX_JOINED_SEGMENTS) {
      return Object.prototype.hasOwnProperty.call(obj, path) ? obj[path] : undefined;
    }
    let current = obj;
    for (let i = 0; i < tokens.length;) {
      if (!current || typeof current !== 'object') {
        return undefined;
      }
      let next;
      let nextPath = '';
      for (let j = i; j < tokens.length; ++j) {
        if (j !== i) {
          nextPath += keySeparator;
        }
        nextPath += tokens[j];
        next = current[nextPath];
        // like the top-level lookup above, don't resolve to built-in methods such as
        // `constructor` or `toString`, which would be printed as function source,
        // and don't walk into the prototype via `__proto__`
        if (
          (typeof next === 'function' || nextPath === '__proto__') &&
          !Object.prototype.hasOwnProperty.call(current, nextPath)
        ) {
          next = undefined;
        }
        if (next !== undefined) {
          if (['string', 'number', 'boolean'].includes(typeof next) && j < tokens.length - 1) {
            continue;
          }
          i += j - i + 1;
          break;
        }
      }
      current = next;
    }
    return current;
  };

  const getCleanedCode = (code) => code?.replace(/_/g, '-');

  const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r';

  // The parentheses of a format's options, without those in a quoted option value: a quote opens a value right
  // after `(`, `:` or `;` and closes before `)` or `;`, so `text: '('` is one value and the apostrophe of
  // `text: don't` is no quote.
  const hasUnclosedParen = (str) => {
    let depth = 0;
    let quoted = false;
    let prev = ''; // the last character before i that is not a space, outside a quoted value
    for (let i = 0; i < str.length; i += 1) {
      const c = str[i];
      if (quoted) {
        if (c === "'") {
          let j = i + 1;
          while (j < str.length && isSpace(str[j])) j += 1;
          if (str[j] === ')' || str[j] === ';') {
            quoted = false;
            prev = c;
          }
        }
      } else if (c === "'" && (prev === '(' || prev === ':' || prev === ';')) {
        quoted = true;
      } else {
        if (c === '(') depth += 1;
        else if (c === ')' && depth > 0) depth -= 1;
        if (!isSpace(c)) prev = c;
      }
    }
    return depth > 0;
  };

  // Formats split at the format separator, keeping a separator inside the parentheses of a format's options:
  // `join(separator: ', '), uppercase` gives `join(separator: ', ')` and ` uppercase`.
  const splitFormats = (str, separator) => {
    const raw = str.split(separator);
    const formats = [];
    for (let i = 0; i < raw.length; i += 1) {
      let f = raw[i];
      while (hasUnclosedParen(f) && i + 1 < raw.length) {
        i += 1;
        f = `${f}${separator}${raw[i]}`;
      }
      formats.push(f);
    }
    return formats;
  };

  const consoleLogger = {
    type: 'logger',

    log(args) {
      this.output('log', args);
    },

    warn(args) {
      this.output('warn', args);
    },

    error(args) {
      this.output('error', args);
    },

    output(type, args) {
      /* eslint no-console: 0 */
      console?.[type]?.apply?.(console, args);
    },
  };

  // Each i18next instance has its own Logger (clones share their parent's); the default export serves
  // the classes when they are used without an instance.
  class Logger {
    constructor(concreteLogger, options = {}) {
      this.init(concreteLogger, options);
    }

    init(concreteLogger, options = {}) {
      this.prefix = options.prefix || 'i18next:';
      this.logger = concreteLogger || consoleLogger;
      this.options = options;
      this.debug = options.debug;
      this.seen = new Set();
    }

    log(...args) {
      return this.forward(args, 'log', '', true);
    }

    warn(...args) {
      return this.forward(args, 'warn', '', true);
    }

    error(...args) {
      return this.forward(args, 'error', '');
    }

    deprecate(...args) {
      return this.forward(args, 'warn', 'WARNING DEPRECATED: ', true);
    }

    // A debug message logged once per key. ponytail: remembers 1000 keys per logger, then stays quiet
    once(key, lvl, ...args) {
      if (!this.debug || this.seen.has(key) || this.seen.size >= 1000) return null;
      this.seen.add(key);
      return this[lvl](...args);
    }

    forward(args, lvl, prefix, debugOnly) {
      if (debugOnly && !this.debug) return null;
      // Strip control characters from string args to prevent log forging via
      // user-controlled translation keys, languages, namespaces, or interpolation
      // variable names (CWE-117).
      // eslint-disable-next-line no-control-regex
      args = args.map((a) => (isString(a) ? a.replace(/[\r\n\x00-\x1F\x7F]/g, ' ') : a));
      if (isString(args[0])) args[0] = `${prefix}${this.prefix} ${args[0]}`;
      return this.logger[lvl](args);
    }

    create(moduleName) {
      return new Logger(this.logger, {
        ...{ prefix: `${this.prefix}:${moduleName}:` },
        ...this.options,
      });
    }

    clone(options) {
      options = options || this.options;
      options.prefix = options.prefix || this.prefix;
      return new Logger(this.logger, options);
    }
  }

  const baseLogger = new Logger();

  // the listeners passed to once(): off() looks for their wrappers, and stays O(1) for all others
  const onceListeners = new WeakSet();

  class EventEmitter {
    constructor() {
      // This is an Object containing Maps:
      //
      // { [event: string]: Map<listener: function, numTimesAdded: number> }
      //
      // We use a Map for O(1) insertion/deletion and because it can have functions as keys.
      //
      // We keep track of numTimesAdded (the number of times it was added) because if you attach the same listener twice,
      // we should actually call it twice for each emitted event.
      this.observers = {};
    }

    on(events, listener) {
      events.split(' ').forEach((event) => {
        if (!this.observers[event]) this.observers[event] = new Map();
        const numListeners = this.observers[event].get(listener) || 0;
        this.observers[event].set(listener, numListeners + 1);
      });
      return this;
    }

    off(events, listener) {
      // like on(), a string lists events separated by spaces; anything else is looked up as it is
      (typeof events === 'string' ? events.split(' ') : [events]).forEach((event) => {
        if (!this.observers[event]) return;
        if (!listener) {
          delete this.observers[event];
          return;
        }

        this.observers[event].delete(listener);
        if (onceListeners.has(listener)) {
          this.observers[event].forEach((_, observer) => {
            if (observer.listener === listener) this.observers[event].delete(observer);
          });
        }
      });
    }

    once(event, listener) {
      const wrapper = (...args) => {
        // removed first, so a listener that emits the same event again or throws still runs once
        this.off(event, wrapper);
        listener(...args);
      };
      wrapper.listener = listener;
      onceListeners.add(listener);
      this.on(event, wrapper);
      return this;
    }

    emit(event, ...args) {
      if (this.observers[event]) {
        const cloned = Array.from(this.observers[event].entries());
        cloned.forEach(([observer, numTimesAdded]) => {
          for (let i = 0; i < numTimesAdded; i++) {
            observer(...args);
          }
        });
      }

      if (this.observers['*']) {
        const cloned = Array.from(this.observers['*'].entries());
        cloned.forEach(([observer, numTimesAdded]) => {
          for (let i = 0; i < numTimesAdded; i++) {
            observer(event, ...args);
          }
        });
      }
    }
  }

  // Bundles already seen with keys, shared across instances so SSR setups reusing the same
  // resources skip enumerating large bundles on every init (#2449). Only "non-empty" is cached:
  // no API removes single keys from a bundle, so a non-empty bundle stays non-empty.
  // ponytail: a bundle emptied by hand with `delete` on every key keeps counting as non-empty
  const nonEmptyBundles = new WeakSet();

  // The dotted form, addResource('en.translation.key', value), was removed in v27: without this check its
  // value would land in options.ns, or an object would and break the next lookup
  const assertSeparateArguments = (method, ...args) => {
    if (args.some((a) => !isString(a))) {
      throw new TypeError(
        `${method}: pass language, namespace${method === 'addResource' ? ' and key' : ''} as separate strings; the dotted form ('en.translation.key') was removed in i18next v27`,
      );
    }
  };

  class ResourceStore extends EventEmitter {
    constructor(
      data,
      options = { ns: ['translation'], defaultNS: 'translation' },
      logger = baseLogger,
    ) {
      super();

      this.data = data || {};
      this.options = options;
      this.logger = logger.create('resourceStore');
      if (this.options.keySeparator === undefined) {
        this.options.keySeparator = '.';
      }
      if (this.options.ignoreJSONStructure === undefined) {
        this.options.ignoreJSONStructure = true;
      }
    }

    addNamespaces(ns) {
      if (!this.options.ns.includes(ns)) {
        this.options.ns.push(ns);
      }
    }

    removeNamespaces(ns) {
      const index = this.options.ns.indexOf(ns);
      if (index > -1) {
        this.options.ns.splice(index, 1);
      }
    }

    getResource(lng, ns, key, options = {}) {
      const keySeparator =
        options.keySeparator !== undefined ? options.keySeparator : this.options.keySeparator;

      const ignoreJSONStructure =
        options.ignoreJSONStructure !== undefined
          ? options.ignoreJSONStructure
          : this.options.ignoreJSONStructure;

      // A spread into an array, not into push(): as call arguments, a key of about 100,000 segments
      // went past the engine's limit and t() threw `RangeError: Maximum call stack size exceeded`
      let path = [lng, ns];
      if (key) {
        if (Array.isArray(key)) {
          path = [lng, ns, ...key];
        } else if (isString(key) && keySeparator) {
          path = [lng, ns, ...key.split(keySeparator)];
        } else {
          path.push(key);
        }
      }

      const result = getPath(this.data, path);
      // false, 0 and '' are values; null (not a valid lookup by default) still falls back to a flat key
      if (result != null || !ignoreJSONStructure || !isString(key)) return result;

      return deepFind(this.data?.[lng]?.[ns], key, keySeparator);
    }

    addResource(lng, ns, key, value, options = { silent: false }) {
      assertSeparateArguments('addResource', lng, ns, key);
      const keySeparator =
        options.keySeparator !== undefined ? options.keySeparator : this.options.keySeparator;

      let path = [lng, ns];
      if (key) path = path.concat(keySeparator ? key.split(keySeparator) : key);

      this.addNamespaces(ns);

      setPath(this.data, path, value);

      if (!options.silent) this.emit('added', lng, ns, key, value);
    }

    addResources(lng, ns, resources, options = { silent: false }) {
      assertSeparateArguments('addResources', lng, ns);
      // every value, as addResource() takes it (numbers, booleans and objects were dropped)
      Object.keys(resources || {}).forEach((m) => {
        if (m === '__proto__' || m === 'constructor') return;
        this.addResource(lng, ns, m, resources[m], { silent: true });
      });
      if (!options.silent) this.emit('added', lng, ns, resources);
    }

    addResourceBundle(
      lng,
      ns,
      resources,
      deep,
      overwrite,
      options = { silent: false, skipCopy: false },
    ) {
      assertSeparateArguments('addResourceBundle', lng, ns);
      const path = [lng, ns];

      this.addNamespaces(ns);

      let pack = getPath(this.data, path) || {};

      if (!options.skipCopy) resources = JSON.parse(JSON.stringify(resources)); // make a copy to fix #2081

      if (deep) {
        deepExtend(pack, resources, overwrite);
      } else {
        pack = { ...pack, ...resources };
      }

      setPath(this.data, path, pack);

      if (!options.silent) this.emit('added', lng, ns, resources);
    }

    removeResourceBundle(lng, ns) {
      if (this.hasResourceBundle(lng, ns)) {
        delete this.data[lng][ns];
      }
      this.removeNamespaces(ns);

      this.emit('removed', lng, ns);
    }

    hasResourceBundle(lng, ns) {
      return this.getResource(lng, ns) !== undefined;
    }

    getResourceBundle(lng, ns) {
      if (!ns) ns = this.options.defaultNS;
      return this.getResource(lng, ns);
    }

    getDataByLanguage(lng) {
      return this.data[lng];
    }

    hasLanguageSomeTranslations(lng) {
      const data = this.getDataByLanguage(lng);
      const n = (data && Object.keys(data)) || [];
      return !!n.find((v) => {
        const bundle = data[v];
        if (nonEmptyBundles.has(bundle)) return true;
        if (!bundle || Object.keys(bundle).length === 0) return false;
        if (typeof bundle === 'object') nonEmptyBundles.add(bundle);
        return true;
      });
    }

    toJSON() {
      return this.data;
    }
  }

  const PATH_KEY = Symbol('i18next/PATH_KEY');

  function createProxy() {
    const state = [];
    // `Object.create(null)` to prevent prototype pollution
    const handler = Object.create(null);
    let proxy;
    handler.get = (target, key) => {
      proxy?.revoke?.();
      if (key === PATH_KEY) return state;
      state.push(key);
      proxy = Proxy.revocable(target, handler);
      return proxy.proxy;
    };
    return Proxy.revocable(Object.create(null), handler).proxy;
  }

  function keysFromSelector(selector, opts) {
    const { [PATH_KEY]: path } = selector(createProxy());

    // keySeparator: false joins with '.', as getFixedT() joins a key prefix: `$.a.b` is the flat key 'a.b'
    // (joined with false it was 'afalseb')
    const keySeparator = opts?.keySeparator || '.';
    const nsSeparator = opts?.nsSeparator ?? ':';
    const strict = opts?.enableSelector === 'strict';

    // Default mode (v25.8.19): when `ns` is an array of two or more namespaces,
    // GetSource exposes the primary namespace's keys flat on `$`, while secondary
    // namespaces are hung off `$` under their own name (e.g. `$.ns3.fromNs3`).
    // Only a leading segment equal to a *secondary* namespace is rewritten.
    // Single-string ns and primary-prefixed paths stay flat (preserves #2405).
    //
    // Strict mode: `NsResource` drops its flattened-primary form at the type
    // level — `$` exposes namespaces uniformly, primary included. So `path[0]`
    // is *always* a namespace identifier when it matches the scope's ns list,
    // and we rewrite to `ns<sep>rest` regardless of single/multi-ns scope and
    // regardless of primary vs secondary. See #2429.
    if (path.length > 1 && nsSeparator) {
      const ns = opts?.ns;
      const nsList = strict
        ? Array.isArray(ns)
          ? ns
          : ns
            ? [ns]
            : null
        : Array.isArray(ns)
          ? ns
          : null;

      if (nsList) {
        const candidates = strict ? nsList : nsList.length > 1 ? nsList.slice(1) : [];
        if (candidates.includes(path[0])) {
          return `${path[0]}${nsSeparator}${path.slice(1).join(keySeparator)}`;
        }
      }
    }

    return path.join(keySeparator);
  }

  // 0n too: a BigInt count looks up the _zero form as 0 does
  const isZeroCount = (count) => count === 0 || (typeof count === 'bigint' && !count);

  const shouldHandleAsObject = (res) =>
    !isString(res) && typeof res !== 'boolean' && typeof res !== 'number';

  class Translator extends EventEmitter {
    constructor(services, options = {}) {
      super();

      copy(
        [
          'resourceStore',
          'languageUtils',
          'pluralResolver',
          'interpolator',
          'backendConnector',
          'i18nFormat',
          'utils',
          'postProcessors',
        ],
        services,
        this,
      );

      this.options = options;
      if (this.options.keySeparator === undefined) {
        this.options.keySeparator = '.';
      }

      this.logger = (services.logger || baseLogger).create('translator');

      this.checkedLoadedFor = {};
    }

    changeLanguage(lng) {
      if (lng) this.language = lng;
    }

    exists(key, o = { interpolation: {} }) {
      const opt = { ...o };
      if (key == null) return false;
      const resolved = this.resolve(key, opt);

      // If no resource found, return false
      if (resolved?.res === undefined) return false;

      // Check if the resolved resource is an object
      const isObject = shouldHandleAsObject(resolved.res);

      // If returnObjects is explicitly set to false and the resource is an object, return false
      if (opt.returnObjects === false && isObject) {
        return false;
      }

      // Otherwise return true (resource exists)
      return true;
    }

    extractFromKey(key, opt) {
      let nsSeparator = opt.nsSeparator !== undefined ? opt.nsSeparator : this.options.nsSeparator;
      if (nsSeparator === undefined) nsSeparator = ':';

      const keySeparator =
        opt.keySeparator !== undefined ? opt.keySeparator : this.options.keySeparator;

      let namespaces = opt.ns || this.options.defaultNS || [];
      const wouldCheckForNsInKey = nsSeparator && key.includes(nsSeparator);
      // Only read for a key with the namespace separator: skip the regex for every other key.
      const seemsNaturalLanguage =
        wouldCheckForNsInKey &&
        !this.options.userDefinedKeySeparator &&
        !opt.keySeparator &&
        !this.options.userDefinedNsSeparator &&
        !opt.nsSeparator &&
        !looksLikeObjectPath(key, nsSeparator, keySeparator);
      if (wouldCheckForNsInKey && !seemsNaturalLanguage) {
        const m = key.match(this.interpolator.nestingRegexp);
        if (m && m.length > 0) {
          return {
            key,
            namespaces: isString(namespaces) ? [namespaces] : namespaces,
          };
        }
        const parts = key.split(nsSeparator);
        if (
          nsSeparator !== keySeparator ||
          (nsSeparator === keySeparator && this.options.ns.includes(parts[0]))
        )
          namespaces = parts.shift();
        // flat keys (keySeparator: false) keep the text after the namespace as it is, not joined with 'false'
        key = parts.join(keySeparator === false ? nsSeparator : keySeparator);
      }

      return {
        key,
        namespaces: isString(namespaces) ? [namespaces] : namespaces,
      };
    }

    translate(keys, o, lastKey) {
      let opt = typeof o === 'object' ? { ...o } : o;
      if (typeof opt !== 'object' && this.options.overloadTranslationOptionHandler) {
        opt = this.options.overloadTranslationOptionHandler(arguments);
      }
      if (typeof opt === 'object') opt = { ...opt };
      if (!opt) opt = {};

      // non valid keys handling
      if (keys == null /* || keys === '' */) return '';
      if (typeof keys === 'function') keys = keysFromSelector(keys, { ...this.options, ...opt });
      if (!Array.isArray(keys)) keys = [String(keys)];
      keys = keys.map((k) =>
        typeof k === 'function' ? keysFromSelector(k, { ...this.options, ...opt }) : String(k),
      );

      const returnDetails =
        opt.returnDetails !== undefined ? opt.returnDetails : this.options.returnDetails;

      // separators
      const keySeparator =
        opt.keySeparator !== undefined ? opt.keySeparator : this.options.keySeparator;

      // get namespace(s)
      const { key, namespaces } = this.extractFromKey(keys[keys.length - 1], opt);
      const namespace = namespaces[namespaces.length - 1];

      let nsSeparator = opt.nsSeparator !== undefined ? opt.nsSeparator : this.options.nsSeparator;
      if (nsSeparator === undefined) nsSeparator = ':';

      // return key on CIMode
      const lng = opt.lng || this.language;
      const appendNamespaceToCIMode =
        opt.appendNamespaceToCIMode || this.options.appendNamespaceToCIMode;
      if (lng?.toLowerCase() === 'cimode') {
        if (appendNamespaceToCIMode) {
          if (returnDetails) {
            return {
              res: `${namespace}${nsSeparator}${key}`,
              usedKey: key,
              exactUsedKey: key,
              usedLng: lng,
              usedNS: namespace,
              usedParams: this.getUsedParamsDetails(opt),
            };
          }
          return `${namespace}${nsSeparator}${key}`;
        }

        if (returnDetails) {
          return {
            res: key,
            usedKey: key,
            exactUsedKey: key,
            usedLng: lng,
            usedNS: namespace,
            usedParams: this.getUsedParamsDetails(opt),
          };
        }
        return key;
      }

      // resolve from store
      const resolved = this.resolve(keys, opt);
      let res = resolved?.res;
      const resUsedKey = resolved?.usedKey || key;
      const resExactUsedKey = resolved?.exactUsedKey || key;

      const noObject = ['[object Number]', '[object Function]', '[object RegExp]'];
      const joinArrays = opt.joinArrays !== undefined ? opt.joinArrays : this.options.joinArrays;

      // object
      const handleAsObjectInI18nFormat = !this.i18nFormat || this.i18nFormat.handleAsObject;
      const needsPluralHandling = opt.count !== undefined && !isString(opt.count);
      const hasDefaultValue = Translator.hasDefaultValue(opt);
      const defaultValueSuffix = needsPluralHandling
        ? this.pluralResolver.getSuffix(lng, opt.count, opt)
        : '';
      const defaultValueSuffixOrdinalFallback =
        opt.ordinal && needsPluralHandling
          ? this.pluralResolver.getSuffix(lng, opt.count, { ordinal: false })
          : '';
      const needsZeroSuffixLookup = needsPluralHandling && !opt.ordinal && isZeroCount(opt.count);
      const sep = this.options.pluralSeparator;
      // like the lookup: the plain default value first, then the "other" form
      const otherDefaultValue =
        opt.defaultValue ??
        (needsPluralHandling
          ? opt[`defaultValue${opt.ordinal ? `${sep}ordinal${sep}` : sep}other`]
          : undefined);
      const countDefaultValue =
        opt[`defaultValue${defaultValueSuffix}`] ??
        opt[`defaultValue${defaultValueSuffixOrdinalFallback}`] ??
        otherDefaultValue;
      const defaultValue =
        (needsZeroSuffixLookup ? opt[`defaultValue${sep}zero`] : undefined) ?? countDefaultValue;

      let resForObjHndl = res;
      if (handleAsObjectInI18nFormat && !res && hasDefaultValue) {
        resForObjHndl = defaultValue;
      }

      const handleAsObject = shouldHandleAsObject(resForObjHndl);
      const resType = Object.prototype.toString.apply(resForObjHndl);

      const isObjectHit =
        handleAsObjectInI18nFormat &&
        resForObjHndl &&
        handleAsObject &&
        !noObject.includes(resType) &&
        !(isString(joinArrays) && Array.isArray(resForObjHndl));
      // an object or array without returnObjects: what returnedObjectHandler returns, else it is handled
      // like a missing key below (the default value, else the key), without saving it, as the key exists
      const objectNotReturned = isObjectHit && !opt.returnObjects && !this.options.returnObjects;
      if (objectNotReturned && this.options.returnedObjectHandler) {
        const r = this.options.returnedObjectHandler(resUsedKey, resForObjHndl, {
          ...opt,
          ns: namespaces,
        });
        if (returnDetails) {
          resolved.res = r;
          resolved.usedParams = this.getUsedParamsDetails(opt);
          return resolved;
        }
        return r;
      }
      if (objectNotReturned) {
        this.logger.warn('accessing an object - but returnObjects options is not enabled!');
      }

      if (isObjectHit && !objectNotReturned) {
        // if we got a separator we loop over children - else we just return object as is
        // as having it set to false means no hierarchy so no lookup for nested values
        if (keySeparator) {
          const resTypeIsArray = Array.isArray(resForObjHndl);
          const copy = resTypeIsArray ? [] : {}; // apply child translation on a copy

          const newKeyToUse = resTypeIsArray ? resExactUsedKey : resUsedKey;
          for (const m in resForObjHndl) {
            if (Object.prototype.hasOwnProperty.call(resForObjHndl, m)) {
              const deepKey = `${newKeyToUse}${keySeparator}${m}`;
              if (hasDefaultValue && !res) {
                copy[m] = this.translate(deepKey, {
                  ...opt,
                  defaultValue: shouldHandleAsObject(defaultValue) ? defaultValue[m] : undefined,
                  ...{ joinArrays: false, ns: namespaces },
                });
              } else {
                copy[m] = this.translate(deepKey, {
                  ...opt,
                  ...{ joinArrays: false, ns: namespaces },
                });
              }
              if (copy[m] === deepKey) copy[m] = resForObjHndl[m]; // if nothing found use original value as fallback
            }
          }
          res = copy;
        }
      } else if (handleAsObjectInI18nFormat && isString(joinArrays) && Array.isArray(res)) {
        // array special treatment
        res = res.join(joinArrays);
        if (res) res = this.extendTranslation(res, keys, opt, resolved, lastKey);
      } else {
        // string, empty or null (or an object that is not returned)
        let usedDefault = false;
        let usedKey = false;
        if (objectNotReturned) res = undefined;

        // fallback value (for an object hit, not an object default value either)
        if (
          !this.isValidLookup(res) &&
          hasDefaultValue &&
          !(objectNotReturned && shouldHandleAsObject(defaultValue))
        ) {
          usedDefault = true;
          res = defaultValue;
        }
        // an explicit '' default from code counts: only empty translations fall back (returnEmptyString)
        if (!this.isValidLookup(res) && !(usedDefault && res === '')) {
          usedKey = true;
          res = key;
        }

        const missingKeyNoValueFallbackToKey =
          opt.missingKeyNoValueFallbackToKey || this.options.missingKeyNoValueFallbackToKey;
        const resForMissing = missingKeyNoValueFallbackToKey && usedKey ? undefined : res;

        // save missing
        const updateMissing = hasDefaultValue && defaultValue !== res && this.options.updateMissing;
        if (!objectNotReturned && (usedKey || usedDefault || updateMissing)) {
          this.logger.log(
            updateMissing ? 'updateKey' : 'missingKey',
            lng,
            namespace,
            needsPluralHandling && !updateMissing
              ? `${key}${this.pluralResolver.getSuffix(lng, opt.count, opt)}`
              : key,
            updateMissing ? defaultValue : res,
          );
          // The second lookup only feeds a debug-only warning: skip it without debug.
          if (keySeparator && this.logger.debug) {
            const fk = this.resolve(key, { ...opt, keySeparator: false });
            if (fk && fk.res)
              this.logger.warn(
                'Seems the loaded translations were in flat JSON format instead of nested. Either set keySeparator: false on init or make sure your translations are published in nested format.',
              );
          }

          let lngs = [];
          const fallbackLngs = this.languageUtils.getFallbackCodes(
            this.options.fallbackLng,
            opt.lng || this.language,
          );
          if (this.options.saveMissingTo === 'fallback' && fallbackLngs && fallbackLngs[0]) {
            for (let i = 0; i < fallbackLngs.length; i++) {
              lngs.push(fallbackLngs[i]);
            }
          } else if (this.options.saveMissingTo === 'all') {
            lngs = this.languageUtils.toResolveHierarchy(opt.lng || this.language);
          } else {
            lngs.push(opt.lng || this.language);
          }

          const send = (l, k, specificDefaultValue) => {
            const defaultForMissing =
              hasDefaultValue && specificDefaultValue !== res ? specificDefaultValue : resForMissing;
            if (this.options.missingKeyHandler) {
              this.options.missingKeyHandler(l, namespace, k, defaultForMissing, updateMissing, opt);
            } else if (this.backendConnector?.saveMissing) {
              this.backendConnector.saveMissing(
                l,
                namespace,
                k,
                defaultForMissing,
                updateMissing,
                opt,
                undefined,
                this.utils?.hasLoadedNamespace,
              );
            }
            this.emit('missingKey', l, namespace, k, res);
          };

          if (this.options.saveMissing) {
            if (this.options.saveMissingPlurals && needsPluralHandling) {
              lngs.forEach((language) => {
                const suffixes = this.pluralResolver.getSuffixes(language, opt);
                const zeroDefaultValue = opt[`defaultValue${sep}zero`];

                if (
                  needsZeroSuffixLookup &&
                  zeroDefaultValue !== undefined &&
                  zeroDefaultValue !== null &&
                  !suffixes.includes(`${sep}zero`)
                ) {
                  suffixes.push(`${sep}zero`);
                }
                // a form without its own default: the form for the count gets what t() resolved
                // for it, the others the plain or "other" default (the zero default stays in _zero)
                suffixes.forEach((suffix) => {
                  send(
                    [language],
                    key + suffix,
                    opt[`defaultValue${suffix}`] ??
                      (suffix === defaultValueSuffix ? countDefaultValue : otherDefaultValue) ??
                      defaultValue,
                  );
                });
              });
            } else {
              send(lngs, key, defaultValue);
            }
          }
        }

        // extend
        res = this.extendTranslation(res, keys, opt, resolved, lastKey);

        // append namespace if still key
        if (usedKey && res === key && this.options.appendNamespaceToMissingKey) {
          res = `${namespace}${nsSeparator}${key}`;
        }

        // parseMissingKeyHandler
        if ((usedKey || usedDefault) && this.options.parseMissingKeyHandler) {
          res = this.options.parseMissingKeyHandler(
            this.options.appendNamespaceToMissingKey ? `${namespace}${nsSeparator}${key}` : key,
            usedDefault ? res : undefined,
            opt,
          );
        }
      }

      // return
      if (returnDetails) {
        resolved.res = res;
        resolved.usedParams = this.getUsedParamsDetails(opt);
        return resolved;
      }
      return res;
    }

    extendTranslation(res, key, opt, resolved, lastKey) {
      if (this.i18nFormat?.parse) {
        res = this.i18nFormat.parse(
          res,
          { ...this.options.interpolation.defaultVariables, ...opt },
          opt.lng || this.language || resolved.usedLng,
          resolved.usedNS,
          resolved.usedKey,
          { resolved },
        );
      } else if (!opt.skipInterpolation) {
        // i18next.parsing
        // Per-call interpolation options are set on the interpolator this instance shares with its
        // clones for this call only: whatever way the call ends (a throw included), it gets back
        // the settings it had before, so a nested t() with options of its own hands back the
        // options of the call around it, not the instance's.
        const previous = opt.interpolation ? { ...this.interpolator } : undefined;
        try {
          // inside the try: options that make init() throw halfway are rolled back too
          if (previous)
            this.interpolator.init({
              ...opt,
              ...{ interpolation: { ...this.options.interpolation, ...opt.interpolation } },
            });
          const skipOnVariables =
            isString(res) &&
            (opt?.interpolation?.skipOnVariables !== undefined
              ? opt.interpolation.skipOnVariables
              : this.options.interpolation.skipOnVariables);
          let nestBef;
          if (skipOnVariables) {
            const nb = res.includes(this.interpolator.nestingPrefixText)
              ? res.match(this.interpolator.nestingRegexp)
              : null;
            // has nesting aftbeforeer interpolation
            nestBef = nb && nb.length;
          }

          // interpolate
          let data = opt.replace && !isString(opt.replace) ? opt.replace : opt;
          if (this.options.interpolation.defaultVariables)
            data = { ...this.options.interpolation.defaultVariables, ...data };
          res = this.interpolator.interpolate(
            res,
            data,
            opt.lng || this.language || resolved.usedLng,
            opt,
          );

          // nesting
          if (skipOnVariables) {
            const na = res.includes(this.interpolator.nestingPrefixText)
              ? res.match(this.interpolator.nestingRegexp)
              : null;
            // has nesting after interpolation
            const nestAft = na && na.length;
            if (nestBef < nestAft) opt.nest = false;
          }
          if (!opt.lng && resolved && resolved.res) opt.lng = this.language || resolved.usedLng;
          if (opt.nest !== false)
            res = this.interpolator.nest(
              res,
              (...args) => {
                if (lastKey?.[0] === args[0] && !opt.context) {
                  this.logger.warn(
                    `It seems you are nesting recursively key: ${args[0]} in key: ${key[0]}`,
                  );
                  return null;
                }
                return this.translate(...args, key);
              },
              opt,
            );
        } finally {
          if (previous) Object.assign(this.interpolator, previous);
        }
      }

      // post process
      const postProcess = opt.postProcess || this.options.postProcess;
      const postProcessorNames = isString(postProcess) ? [postProcess] : postProcess;

      if (res != null && postProcessorNames?.length && opt.applyPostProcessor !== false) {
        const ppOptions = this.options?.postProcessPassResolved
          ? { i18nResolved: { ...resolved, usedParams: this.getUsedParamsDetails(opt) }, ...opt }
          : opt;
        // the post-processors registered with use() on this instance (or the parent of a clone)
        postProcessorNames.forEach((name) => {
          const processor = this.postProcessors?.[name];
          if (!processor) {
            this.logger.once(
              `postProcess:${name}`,
              'warn',
              `postProcess: '${name}' is not registered on this i18next instance; call use() with it on this instance`,
            );
            return;
          }
          res = processor.process(res, key, ppOptions, this) ?? res;
        });
      }

      return res;
    }

    resolve(keys, opt = {}) {
      let found;
      let usedKey; // plain key
      let exactUsedKey; // key with context / plural
      let usedLng;
      let usedNS;

      if (isString(keys)) keys = [keys];
      if (Array.isArray(keys))
        keys = keys.map((k) =>
          typeof k === 'function' ? keysFromSelector(k, { ...this.options, ...opt }) : k,
        );

      // forEach possible key
      keys.forEach((k) => {
        if (this.isValidLookup(found)) return;
        const extracted = this.extractFromKey(k, opt);
        const key = extracted.key;
        usedKey = key;
        let namespaces = extracted.namespaces;
        if (this.options.fallbackNS) namespaces = namespaces.concat(this.options.fallbackNS);

        const needsPluralHandling = opt.count !== undefined && !isString(opt.count);
        const needsZeroSuffixLookup = needsPluralHandling && !opt.ordinal && isZeroCount(opt.count);
        const needsContextHandling =
          opt.context !== undefined &&
          (isString(opt.context) || typeof opt.context === 'number') &&
          opt.context !== '';

        const codes = opt.lngs
          ? opt.lngs
          : this.languageUtils.toResolveHierarchy(opt.lng || this.language, opt.fallbackLng);

        namespaces.forEach((ns) => {
          if (this.isValidLookup(found)) return;
          usedNS = ns;

          if (
            !this.checkedLoadedFor[`${codes[0]}-${ns}`] &&
            this.utils?.hasLoadedNamespace &&
            !this.utils?.hasLoadedNamespace(usedNS)
          ) {
            this.checkedLoadedFor[`${codes[0]}-${ns}`] = true;
            this.logger.warn(
              `key "${usedKey}" for languages "${codes.join(
              ', ',
            )}" won't get resolved as namespace "${usedNS}" was not yet loaded`,
              'This means something IS WRONG in your setup. You access the t function before i18next.init / i18next.loadNamespace / i18next.changeLanguage was done. Wait for the callback or Promise to resolve before accessing it!!!',
            );
          }

          codes.forEach((code) => {
            if (this.isValidLookup(found)) return;
            usedLng = code;

            const finalKeys = [key];

            if (this.i18nFormat?.addLookupKeys) {
              this.i18nFormat.addLookupKeys(finalKeys, key, code, ns, opt);
            } else {
              let pluralSuffix;
              if (needsPluralHandling)
                pluralSuffix = this.pluralResolver.getSuffix(code, opt.count, opt);
              const zeroSuffix = `${this.options.pluralSeparator}zero`;
              const ordinalPrefix = `${this.options.pluralSeparator}ordinal${this.options.pluralSeparator}`;
              // get key for plural if needed
              if (needsPluralHandling) {
                if (opt.ordinal && pluralSuffix.startsWith(ordinalPrefix)) {
                  finalKeys.push(
                    key + pluralSuffix.replace(ordinalPrefix, this.options.pluralSeparator),
                  );
                }
                finalKeys.push(key + pluralSuffix);
                if (needsZeroSuffixLookup) {
                  finalKeys.push(key + zeroSuffix);
                }
              }

              // get key for context if needed
              if (needsContextHandling) {
                const contextKey = `${key}${this.options.contextSeparator || '_'}${opt.context}`;
                finalKeys.push(contextKey);

                // get key for context + plural if needed
                if (needsPluralHandling) {
                  if (opt.ordinal && pluralSuffix.startsWith(ordinalPrefix)) {
                    finalKeys.push(
                      contextKey + pluralSuffix.replace(ordinalPrefix, this.options.pluralSeparator),
                    );
                  }
                  finalKeys.push(contextKey + pluralSuffix);
                  if (needsZeroSuffixLookup) {
                    finalKeys.push(contextKey + zeroSuffix);
                  }
                }
              }

              // last in this language: the "other" form, as in CLDR's lateral inheritance (a missing plural
              // category falls back to "other" before the parent locale). After the plain key, so `key` +
              // `key_other` still resolves `key`; before the next fallback language.
              if (needsPluralHandling) {
                const otherSuffix = `${opt.ordinal ? ordinalPrefix : this.options.pluralSeparator}other`;
                if (pluralSuffix !== otherSuffix) {
                  if (needsContextHandling) {
                    finalKeys.unshift(
                      `${key}${this.options.contextSeparator || '_'}${opt.context}${otherSuffix}`,
                    );
                  }
                  finalKeys.unshift(key + otherSuffix);
                }
              }
            }

            // iterate over finalKeys starting with most specific pluralkey (-> contextkey only) -> singularkey only
            let possibleKey;
            while ((possibleKey = finalKeys.pop())) {
              if (!this.isValidLookup(found)) {
                exactUsedKey = possibleKey;
                found = this.getResource(code, ns, possibleKey, opt);
              }
            }
          });
        });
      });

      return { res: found, usedKey, exactUsedKey, usedLng, usedNS };
    }

    isValidLookup(res) {
      return (
        res !== undefined &&
        !(!this.options.returnNull && res === null) &&
        !(!this.options.returnEmptyString && res === '')
      );
    }

    getResource(code, ns, key, options = {}) {
      if (this.i18nFormat?.getResource) return this.i18nFormat.getResource(code, ns, key, options);
      return this.resourceStore.getResource(code, ns, key, options);
    }

    getUsedParamsDetails(options = {}) {
      // we need to remember to extend this array whenever new option properties are added
      const optionsKeys = [
        'defaultValue',
        'ordinal',
        'context',
        'replace',
        'lng',
        'lngs',
        'fallbackLng',
        'ns',
        'keySeparator',
        'nsSeparator',
        'returnObjects',
        'returnDetails',
        'joinArrays',
        'postProcess',
        'interpolation',
      ];

      const useOptionsReplaceForData = options.replace && !isString(options.replace);
      let data = useOptionsReplaceForData ? options.replace : options;
      if (useOptionsReplaceForData && typeof options.count !== 'undefined') {
        data = { ...data, count: options.count };
      }

      if (this.options.interpolation.defaultVariables) {
        data = { ...this.options.interpolation.defaultVariables, ...data };
      }

      // avoid reporting options (execpt count) as usedParams
      if (!useOptionsReplaceForData) {
        data = { ...data };
        for (const key of optionsKeys) {
          delete data[key];
        }
      }

      return data;
    }

    static hasDefaultValue(options) {
      const prefix = 'defaultValue';

      for (const option in options) {
        if (
          Object.prototype.hasOwnProperty.call(options, option) &&
          option.startsWith(prefix) &&
          undefined !== options[option]
        ) {
          return true;
        }
      }

      return false;
    }
  }

  class LanguageUtil {
    constructor(options, logger = baseLogger) {
      this.options = options;

      this.supportedLngs = this.options.supportedLngs || false;
      this.logger = logger.create('languageUtils');
      this.resolveHierarchyCache = {};
      this.formattedCodes = new Map();
    }

    clearCache() {
      this.resolveHierarchyCache = {};
      this.formattedCodes.clear();
    }

    getScriptPartFromCode(code) {
      code = getCleanedCode(code);
      if (!code || !code.includes('-')) return null;

      const p = code.split('-');
      if (p.length === 2) return null;
      p.pop();
      if (p[p.length - 1].toLowerCase() === 'x') return null;
      return this.formatLanguageCode(p.join('-'));
    }

    getLanguagePartFromCode(code) {
      code = getCleanedCode(code);
      if (!code) return code;
      // formatted like the language part of a code with subtags: 'AR' is 'ar' as 'AR-EG' gives 'ar'
      if (!code.includes('-')) return this.formatLanguageCode(code);

      const p = code.split('-');
      return this.formatLanguageCode(p[0]);
    }

    // Canonical form of a code with subtags ('en-us' -> 'en-US', 'iw-IL' -> 'he-IL', as before v27); a code
    // without subtags only gets its canonical casing ('EN' -> 'en', 'TL' -> 'tl'), aliases stay ('tl', 'iw'). A code
    // that is not BCP 47 (getCanonicalLocales throws) stays as it is. cleanCode: false keeps a code without
    // subtags as it is (before v27).
    formatLanguageCode(code) {
      if (!isString(code)) return code;
      let formatted = this.formattedCodes.get(code);
      if (formatted !== undefined) return formatted;
      formatted = this.formatUncached(code);
      // ponytail: codes come from outside (detectors), so the cache is emptied at 1000 codes instead of growing
      if (this.formattedCodes.size >= 1000) this.formattedCodes.clear();
      this.formattedCodes.set(code, formatted);
      return formatted;
    }

    formatUncached(code) {
      const hasSubtags = code.includes('-');
      if (hasSubtags || this.options.cleanCode !== false) {
        let canonical;
        try {
          canonical = Intl.getCanonicalLocales(code)[0];
        } catch (e) {
          /* fall through */
        }
        if (canonical && (hasSubtags || canonical.toLowerCase() === code.toLowerCase())) {
          return this.options.lowerCaseLng ? canonical.toLowerCase() : canonical;
        }
        // an alias Intl would replace ('TL' -> 'fil', 'IW' -> 'he'): only its casing changes ('tl', 'iw')
        if (canonical) return code.toLowerCase();
      }
      return this.options.lowerCaseLng || (this.options.cleanCode && !hasSubtags)
        ? code.toLowerCase()
        : code;
    }

    isSupportedCode(code) {
      if (this.options.load === 'languageOnly' || this.options.nonExplicitSupportedLngs) {
        code = this.getLanguagePartFromCode(code);
      }
      if (!this.supportedLngs || !this.supportedLngs.length) return true;
      if (!Array.isArray(this.supportedLngs)) return this.supportedLngs.includes(code);
      // compared formatted, like every other code: 'pt-br' and 'pt-BR' match, all lowercase with lowerCaseLng
      const formatted = this.formatLanguageCode(code);
      return this.supportedLngs.some(
        (supportedLng) => this.formatLanguageCode(supportedLng) === formatted,
      );
    }

    getBestMatchFromCodes(codes) {
      if (!codes) return null;

      let found;

      // pick first supported code or if no restriction pick the first one (highest prio)
      codes.forEach((code) => {
        if (found) return;
        const cleanedLng = this.formatLanguageCode(code);
        if (!this.options.supportedLngs || this.isSupportedCode(cleanedLng)) found = cleanedLng;
      });

      // if we got no match in supportedLngs yet - check for similar locales
      // first  de-CH --> de
      // second de-CH --> de-DE
      if (!found && this.options.supportedLngs) {
        codes.forEach((code) => {
          if (found) return;

          const lngScOnly = this.getScriptPartFromCode(code);

          if (this.isSupportedCode(lngScOnly)) return (found = lngScOnly);

          const lngOnly = this.getLanguagePartFromCode(code);

          if (this.isSupportedCode(lngOnly)) return (found = lngOnly);

          found = this.options.supportedLngs
            .map((supportedLng) => this.formatLanguageCode(supportedLng))
            .find((supportedLng) => {
              if (supportedLng === lngOnly) return true;
              if (!supportedLng.includes('-') && !lngOnly.includes('-')) return false;
              if (
                supportedLng.includes('-') &&
                !lngOnly.includes('-') &&
                supportedLng.slice(0, supportedLng.indexOf('-')) === lngOnly
              )
                return true;
              return false;
            });
        });
      }
      // if nothing found, use fallbackLng
      if (!found) found = this.getFallbackCodes(this.options.fallbackLng)[0];

      return found;
    }

    getFallbackCodes(fallbacks, code) {
      if (!fallbacks) return [];
      if (typeof fallbacks === 'function') fallbacks = fallbacks(code);
      if (isString(fallbacks)) fallbacks = [fallbacks];
      if (Array.isArray(fallbacks)) return fallbacks;

      const getOwnFallback = (key) =>
        Object.prototype.hasOwnProperty.call(fallbacks, key) ? fallbacks[key] : undefined;
      if (!code) return getOwnFallback('default') || [];

      // assume we have an object defining fallbacks
      let found = getOwnFallback(code);
      if (!found) found = getOwnFallback(this.getScriptPartFromCode(code));
      if (!found) found = getOwnFallback(this.formatLanguageCode(code));
      if (!found) found = getOwnFallback(this.getLanguagePartFromCode(code));
      if (!found) found = getOwnFallback('default');

      return found || [];
    }

    toResolveHierarchy(code, fallbackCode) {
      const fallbackLng = this.options.fallbackLng;
      // join so in-place array mutation (fallbackLng.push(...)) also invalidates, not only reassignment
      const fallbackLngKey = Array.isArray(fallbackLng) ? fallbackLng.join('|') : fallbackLng;
      if (fallbackLngKey !== this._cachedFallbackLng) {
        this.resolveHierarchyCache = {};
        this._cachedFallbackLng = fallbackLngKey;
      }

      const hasCacheableFallback =
        fallbackCode === undefined || fallbackCode === false || isString(fallbackCode);
      const usesUncacheableOptionsFallback =
        fallbackCode === undefined && typeof this.options.fallbackLng === 'function';
      const cacheable = isString(code) && hasCacheableFallback && !usesUncacheableOptionsFallback;
      let cacheKey = null;
      if (cacheable) {
        let fallbackCacheKey;
        if (fallbackCode === undefined) fallbackCacheKey = 'undefined';
        else if (fallbackCode === false) fallbackCacheKey = 'boolean:false';
        else fallbackCacheKey = `string:${fallbackCode}`;
        cacheKey = `${code.length}:${code}|${fallbackCacheKey}`;
      }
      if (cacheKey !== null) {
        const cached = this.resolveHierarchyCache[cacheKey];
        if (cached !== undefined) return cached.slice();
      }

      const fallbackCodes = this.getFallbackCodes(
        (fallbackCode === false ? [] : fallbackCode) || this.options.fallbackLng || [],
        code,
      );

      const codes = [];
      const addCode = (c) => {
        if (!c) return;
        if (this.isSupportedCode(c)) {
          codes.push(c);
        } else {
          this.logger.warn(`rejecting language code not found in supportedLngs: ${c}`);
        }
      };

      if (isString(code) && (code.includes('-') || code.includes('_'))) {
        if (this.options.load !== 'languageOnly') addCode(this.formatLanguageCode(code));
        if (this.options.load !== 'languageOnly' && this.options.load !== 'currentOnly')
          addCode(this.getScriptPartFromCode(code));
        if (this.options.load !== 'currentOnly') addCode(this.getLanguagePartFromCode(code));
      } else if (isString(code)) {
        addCode(this.formatLanguageCode(code));
      }

      fallbackCodes.forEach((fc) => {
        // compare the formatted code, so a fallback like 'de-ch' doesn't repeat 'de-CH'
        const formattedFc = this.formatLanguageCode(fc);
        if (!codes.includes(formattedFc)) addCode(formattedFc);
      });

      if (cacheKey !== null) {
        // ponytail: codes come from outside (detectors), so the cache is emptied at 1000 codes, as formattedCodes
        if (Object.keys(this.resolveHierarchyCache).length >= 1000) this.resolveHierarchyCache = {};
        this.resolveHierarchyCache[cacheKey] = codes;
        return codes.slice();
      }

      return codes;
    }
  }

  const suffixesOrder = {
    zero: 0,
    one: 1,
    two: 2,
    few: 3,
    many: 4,
    other: 5,
  };

  const dummyRule = {
    select: (count) => count === 1 ? 'one' : 'other',
    resolvedOptions: () => ({
      pluralCategories: ['one', 'other']
    })
  };

  class PluralResolver {
    constructor(languageUtils, options = {}, logger = baseLogger) {
      this.languageUtils = languageUtils;
      this.options = options;

      this.logger = logger.create('pluralResolver');

      // Cache calls to Intl.PluralRules, since repeated calls can be slow in runtimes like React Native
      // and the memory usage difference is negligible
      this.pluralRulesCache = {};
    }

    clearCache() {
      this.pluralRulesCache = {};
    }

    getRule(code, options = {}) {
      const cleanedCode = getCleanedCode(code === 'dev' ? 'en' : code);
      const type = options.ordinal ? 'ordinal' : 'cardinal';
      const cacheKey = JSON.stringify({ cleanedCode, type });

      if (cacheKey in this.pluralRulesCache) {
        return this.pluralRulesCache[cacheKey];
      }

      let rule;

      try {
        rule = new Intl.PluralRules(cleanedCode, { type });
      } catch (err) {
        if (typeof Intl === 'undefined') {
          this.logger.error('No Intl support, please use an Intl polyfill!');
          return dummyRule;
        }
        if (!code.match(/-|_/)) return dummyRule;
        const lngPart = this.languageUtils.getLanguagePartFromCode(code);
        rule = this.getRule(lngPart, options);
      }

      // ponytail: codes come from outside (detectors), so the cache is emptied at 1000 rules, as formattedCodes
      if (Object.keys(this.pluralRulesCache).length >= 1000) this.pluralRulesCache = {};
      this.pluralRulesCache[cacheKey] = rule;
      return rule;
    }

    needsPlural(code, options = {}) {
      let rule = this.getRule(code, options);
      if (!rule) rule = this.getRule('dev', options);
      return rule?.resolvedOptions().pluralCategories.length > 1;
    }

    getPluralFormsOfKey(code, key, options = {}) {
      return this.getSuffixes(code, options).map((suffix) => `${key}${suffix}`);
    }

    getSuffixes(code, options = {}) {
      let rule = this.getRule(code, options);
      if (!rule) rule = this.getRule('dev', options);
      if (!rule) return [];

      return rule.resolvedOptions().pluralCategories
        .sort((pluralCategory1, pluralCategory2) => suffixesOrder[pluralCategory1] - suffixesOrder[pluralCategory2])
        .map(pluralCategory => `${this.options.prepend}${options.ordinal ? `ordinal${this.options.prepend}` : ''}${pluralCategory}`);
    }

    getSuffix(code, count, options = {}) {
      const rule = this.getRule(code, options);

      if (rule) {
        // Intl.PluralRules takes a number only: a BigInt count (e.g. a COUNT(*) from a database driver) threw
        const n = typeof count === 'bigint' ? Number(count) : count;
        return `${this.options.prepend}${options.ordinal ? `ordinal${this.options.prepend}` : ''}${rule.select(n)}`;
      }

      this.logger.warn(`no plural rule found for: ${code}`);
      return this.getSuffix('dev', count, options);
    }
  }

  const deepFindWithDefaults = (
    data,
    defaultData,
    key,
    keySeparator = '.',
    ignoreJSONStructure = true,
  ) => {
    let path = getPathWithDefaults(data, defaultData, key);
    // false, 0 and '' are values; null still falls back to a flat key
    if (path == null && ignoreJSONStructure && isString(key)) {
      path = deepFind(data, key, keySeparator);
      if (path === undefined) path = deepFind(defaultData, key, keySeparator);
    }
    return path;
  };

  // A value inside the `{ ... }` options of a `$t(key, { ... })`, escaped for a JSON string:
  // it can not end the string, and no markup reaches the output if the options do not parse.
  const escapeNestingOptionsValue = (value) =>
    makeString(value).replace(
      // eslint-disable-next-line no-control-regex
      /["'\\&<>\u0000-\u001f]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );

  class Interpolator {
    constructor(options = {}, logger = baseLogger) {
      this.logger = logger.create('interpolator');

      this.options = options;
      this.format = options?.interpolation?.format || ((value) => value);
      this.init(options);
    }

    init(options = {}) {
      if (!options.interpolation) options.interpolation = { escapeValue: true };

      const {
        escape: escape$1,
        escapeValue,
        useRawValueToEscape,
        prefix,
        suffix,
        formatSeparator,
        unescapeSuffix,
        unescapePrefix,
        nestingPrefix,
        nestingSuffix,
        nestingOptionsSeparator,
        maxReplaces,
        alwaysFormat,
      } = options.interpolation;

      this.escape = escape$1 !== undefined ? escape$1 : escape;
      this.escapeValue = escapeValue !== undefined ? escapeValue : true;
      this.useRawValueToEscape = useRawValueToEscape !== undefined ? useRawValueToEscape : false;

      this.prefix = prefix ? regexEscape(prefix) : '{{';
      this.suffix = suffix ? regexEscape(suffix) : '}}';

      this.formatSeparator = formatSeparator || ',';

      this.unescapePrefix = unescapeSuffix ? '' : unescapePrefix ? regexEscape(unescapePrefix) : '-';
      this.unescapeSuffix = this.unescapePrefix
        ? ''
        : unescapeSuffix
          ? regexEscape(unescapeSuffix)
          : '';

      // the plain texts every match of the regexps starts with: a text without them has no match
      this.prefixText = prefix || '{{';
      this.nestingPrefixText = nestingPrefix || '$t(';
      this.nestingPrefix = regexEscape(nestingPrefix || '$t(');
      this.nestingSuffix = regexEscape(nestingSuffix || ')');

      this.nestingOptionsSeparator = nestingOptionsSeparator || ',';

      this.maxReplaces = maxReplaces || 1000;

      this.alwaysFormat = alwaysFormat !== undefined ? alwaysFormat : false;

      // the regexp
      this.resetRegExp();
    }

    reset() {
      if (this.options) this.init(this.options);
    }

    resetRegExp() {
      const getOrResetRegExp = (existingRegExp, pattern) => {
        if (existingRegExp?.source === pattern) {
          existingRegExp.lastIndex = 0;
          return existingRegExp;
        }
        return new RegExp(pattern, 'g');
      };

      this.regexp = getOrResetRegExp(this.regexp, `${this.prefix}(.+?)${this.suffix}`);
      this.regexpUnescape = getOrResetRegExp(
        this.regexpUnescape,
        `${this.prefix}${this.unescapePrefix}(.+?)${this.unescapeSuffix}${this.suffix}`,
      );
      // Every alternative starts with a different char (plain / " / ' / "("), so there is
      // only one way to split the input. Overlapping alternatives (e.g. `[^()"']+` inside
      // `*?`) backtrack exponentially on an unclosed `$t(` (ReDoS).
      this.nestingRegexp = getOrResetRegExp(
        this.nestingRegexp,
        `${this.nestingPrefix}((?:[^()"']|"[^"]*"|'[^']*'|\\((?:[^()"']|"[^"]*"|'[^']*')*\\))*?)${this.nestingSuffix}`,
      );
    }

    interpolate(str, data, lng, options, escape) {
      let match;
      let value;
      let replaces;
      const original = str;

      const defaultData =
        (this.options && this.options.interpolation && this.options.interpolation.defaultVariables) ||
        {};

      const handleFormat = (key) => {
        if (!key.includes(this.formatSeparator)) {
          const path = deepFindWithDefaults(
            data,
            defaultData,
            key,
            this.options.keySeparator,
            this.options.ignoreJSONStructure,
          );
          return this.alwaysFormat
            ? this.format(path, undefined, lng, { ...options, ...data, interpolationkey: key })
            : path;
        }

        const p = key.split(this.formatSeparator);
        const k = p.shift().trim();
        const f = p.join(this.formatSeparator).trim();

        return this.format(
          deepFindWithDefaults(
            data,
            defaultData,
            k,
            this.options.keySeparator,
            this.options.ignoreJSONStructure,
          ),
          f,
          lng,
          {
            ...options,
            ...data,
            interpolationkey: k,
          },
        );
      };

      this.resetRegExp();

      // Security warning: a `{{- var}}` inside a $t() nesting options block
      // (i.e. $t(key, { ... "{{- var}}" ... })) is inserted unescaped, so an
      // attacker-controlled value that contains `"` can break out of the JSON
      // string literal and inject extra nesting options (e.g. redirect lng/ns).
      // A `{{var}}` there is escaped for JSON by nest(), whatever escapeValue is.
      // See the CHANGELOG (26.0.6 and later) and the security docs.
      // Only with debug, where warn() writes: the regexp is quadratic on a long `$t($t($t(` text,
      // and t() interpolates a missing key, which may come from a request.
      if (this.logger.debug && typeof str === 'string' && /\$t\([^)]*\{[^}]*\{\{-/.test(str)) {
        this.logger.warn(
          'nesting options string contains a variable inserted unescaped with {{- }}: ' +
            'if its value is attacker-controlled it can inject additional nesting options ' +
            '(e.g. redirect lng/ns). Use {{var}} there, which is escaped for the options, or ' +
            'sanitise untrusted input before passing it to t().',
        );
      }

      const missingInterpolationHandler =
        options?.missingInterpolationHandler || this.options.missingInterpolationHandler;

      const skipOnVariables =
        options?.interpolation?.skipOnVariables !== undefined
          ? options.interpolation.skipOnVariables
          : this.options.interpolation.skipOnVariables;

      // no placeholder at all: neither regexp can match
      if (isString(str) && !str.includes(this.prefixText)) return str;

      if (!escape) {
        escape = (val) => (this.escapeValue ? this.escape(val) : val);
        // The `{ ... }` options of a `$t(key, { ... })` are left for nest(), which fills them in
        // escaped for JSON. Escaped for HTML here, a value was escaped again by the nested t().
        if (isString(str) && str.includes(this.nestingPrefixText)) {
          const nestingRegexp = new RegExp(this.nestingRegexp);
          const optionsRegexp = new RegExp(`${regexEscape(this.nestingOptionsSeparator)}[ ]*{`);
          let out = '';
          let lastEnd = 0;
          let nesting;
          while ((nesting = nestingRegexp.exec(str))) {
            const inner = nesting.index + this.nestingPrefixText.length;
            const opts = optionsRegexp.exec(nesting[1]);
            const start = opts ? inner + opts.index + opts[0].length - 1 : -1;
            // nest() takes the options up to the last `}` (formatters may follow)
            const end = inner + nesting[1].lastIndexOf('}') + 1;
            // `$t(key, {{- options}})`: the options are a variable, filled in here
            if (start !== -1 && end > start && !str.startsWith(this.prefixText, start)) {
              out +=
                this.interpolate(str.slice(lastEnd, start), data, lng, options, escape) +
                str.slice(start, end);
              lastEnd = end;
            }
          }
          if (lastEnd) return out + this.interpolate(str.slice(lastEnd), data, lng, options, escape);
        }
      }

      const todos = [
        {
          // unescape if has unescapePrefix/Suffix
          regex: this.regexpUnescape,
          safeValue: (val) => val,
        },
        {
          // regular escape on demand
          regex: this.regexp,
          safeValue: escape,
        },
      ];
      // skipOnVariables: the escape pass skips the unescaped values, offset by its own edits.
      const unescapedValues = [];
      let shift = 0;
      todos.forEach((todo) => {
        replaces = 0;
        while ((match = todo.regex.exec(str))) {
          const at = match.index - shift;
          const written = unescapedValues.find(([start, end]) => at >= start && at < end);
          if (written) {
            todo.regex.lastIndex = written[1] + shift;
            continue;
          }
          const matchedVar = match[1].trim();
          const matchEnd = todo.regex.lastIndex;
          value = handleFormat(matchedVar);
          // a formatter or handler that calls t() resets the shared regexps: scan on after this match
          todo.regex.lastIndex = matchEnd;
          if (value === undefined) {
            if (typeof missingInterpolationHandler === 'function') {
              const temp = missingInterpolationHandler(str, match, options);
              todo.regex.lastIndex = matchEnd;
              value = isString(temp) ? temp : '';
            } else if (
              options &&
              Object.prototype.hasOwnProperty.call(
                options,
                matchedVar.split(this.formatSeparator)[0].trim(),
              )
            ) {
              value = ''; // undefined becomes empty string
            } else if (skipOnVariables) {
              // keyed by the placeholder text: both passes see an unescaped `{{- var}}`.
              // Checked here too, so a call without debug does not build the strings.
              if (this.logger.debug) {
                this.logger.once(
                  `${original}\u0000${match[0]}`,
                  'warn',
                  `missed to pass in variable ${matchedVar} for interpolating ${original}`,
                );
              }
              value = match[0];
              continue; // this makes sure it continues to detect others
            } else {
              this.logger.warn(`missed to pass in variable ${matchedVar} for interpolating ${str}`);
              value = '';
            }
          } else if (!isString(value) && !this.useRawValueToEscape) {
            value = makeString(value);
          }
          // makeString: with useRawValueToEscape, `{{- var}}` and escapeValue: false pass the raw value.
          const safeValue = makeString(todo.safeValue(value));
          // Sliced in at match.index: String.replace may hit a copy inside an earlier value.
          str = str.slice(0, match.index) + safeValue + str.slice(match.index + match[0].length);
          if (skipOnVariables) {
            if (todo.regex === this.regexpUnescape) {
              unescapedValues.push([match.index, match.index + safeValue.length]);
            } else {
              shift += safeValue.length - match[0].length;
            }
            // from matchEnd, not from lastIndex: a value's toString or an escape function that calls
            // t() resets the shared regexps too
            todo.regex.lastIndex = matchEnd + safeValue.length - match[0].length;
          } else {
            todo.regex.lastIndex = 0;
          }
          replaces++;
          if (replaces >= this.maxReplaces) {
            break;
          }
        }
      });
      return str;
    }

    nest(str, fc, options = {}) {
      let match;
      let value;

      let clonedOptions;

      // if value is something like "myKey": "lorem $(anotherKey, { "count": {{aValueInOptions}} })"
      const handleHasOptions = (key, inheritedOptions) => {
        const sep = this.nestingOptionsSeparator;
        if (!key.includes(sep)) return key;

        const c = key.split(new RegExp(`${regexEscape(sep)}[ ]*{`));

        const template = `{${c[1]}`;
        key = c[0];
        let optionsString;
        // interpolate() left the variables in the options to this: escaped for JSON, a value is
        // passed on unchanged, and the nested t() escapes it once, as a direct t() call does
        const parse = (escape) => {
          optionsString = this.interpolate(template, inheritedOptions, options.lng, options, escape);
          const matchedSingleQuotes = optionsString.match(/'/g);
          const matchedDoubleQuotes = optionsString.match(/"/g);
          if (
            ((matchedSingleQuotes?.length ?? 0) % 2 === 0 && !matchedDoubleQuotes) ||
            (matchedDoubleQuotes?.length ?? 0) % 2 !== 0
          ) {
            optionsString = optionsString.replace(/'/g, '"');
          }
          return JSON.parse(optionsString);
        };

        try {
          const parsed = parse(escapeNestingOptionsValue);
          // the nested t() does not interpolate these again: their values are escaped here
          const verbatim = this.escapeValue
            ? Object.keys(parsed).filter((k) => k.startsWith('defaultValue') || k === 'joinArrays')
            : [];
          if (verbatim.length) {
            const escaped = parse((val) => escapeNestingOptionsValue(this.escape(val)));
            verbatim.forEach((k) => {
              parsed[k] = escaped[k];
            });
          }

          clonedOptions = inheritedOptions ? { ...inheritedOptions, ...parsed } : parsed;
        } catch (e) {
          this.logger.warn(`failed parsing options string in nesting for key ${key}`, e);
          return `${key}${sep}${optionsString}`;
        }

        // assert we do not get a endless loop on interpolating defaultValue again and again
        if (clonedOptions.defaultValue && clonedOptions.defaultValue.includes(this.prefix))
          delete clonedOptions.defaultValue;
        return key;
      };

      // nothing to nest (the common case): no copy of the regexp to scan with
      if (isString(str) && !str.includes(this.nestingPrefixText)) return str;

      // One pass over the original str with an own copy of the regexp. The nested lookups
      // (fc) reset the shared nestingRegexp, so the loop used to rescan from 0 after every
      // match: quadratic, and it nested again any `$t(...)` inside a resolved value (e.g. a
      // variable the nested lookup kept literal under skipOnVariables).
      const nestingRegexp = new RegExp(this.nestingRegexp);
      let out = '';
      let lastEnd = 0;
      while ((match = nestingRegexp.exec(str))) {
        let formatters = [];

        clonedOptions = { ...options };
        clonedOptions =
          clonedOptions.replace && !isString(clonedOptions.replace)
            ? clonedOptions.replace
            : clonedOptions;
        clonedOptions.applyPostProcessor = false; // avoid post processing on nested lookup
        delete clonedOptions.defaultValue; // assert we do not get a endless loop on interpolating defaultValue again and again

        /**
         * If there is more than one parameter (contains the format separator). E.g.:
         *   - t(a, b)
         *   - t(a, b, c)
         *
         * And those parameters are not dynamic values (parameters do not include curly braces). E.g.:
         *   - Not t(a, { "key": "{{variable}}" })
         *   - Not t(a, b, {"keyA": "valueA", "keyB": "valueB"})
         *
         * Since v25.3.0 also this is possible: https://github.com/i18next/i18next/pull/2325
         */
        const keyEndIndex = /{.*}/s.test(match[1])
          ? match[1].lastIndexOf('}') + 1
          : match[1].indexOf(this.formatSeparator);
        if (keyEndIndex !== -1) {
          // a separator inside a format's options stays: $t(key, join(separator: ', '))
          formatters = splitFormats(match[1].slice(keyEndIndex), this.formatSeparator)
            .map((elem) => elem.trim())
            .filter(Boolean);
          match[1] = match[1].slice(0, keyEndIndex);
        }

        value = fc(handleHasOptions.call(this, match[1].trim(), clonedOptions), clonedOptions);

        // is only the nesting key (key1 = '$(key2)') return the value without stringify
        if (value && match[0] === str && !isString(value)) return value;

        // no string to include or empty
        if (!isString(value)) value = makeString(value);
        if (!value) {
          this.logger.warn(`missed to resolve ${match[1]} for nesting ${str}`);
          value = '';
        }

        if (formatters.length) {
          value = formatters.reduce(
            (v, f) =>
              this.format(v, f, options.lng, { ...options, interpolationkey: match[1].trim() }),
            value.trim(),
          );
        }

        // Nested keys should not be escaped by default #854
        // Sliced in, not String.replace, so `$&`, `$'`, "$`" and `$$` in the value stay literal.
        // makeString: a formatter in the nesting chain may have returned a non-string.
        out += str.slice(lastEnd, match.index) + makeString(value);
        lastEnd = nestingRegexp.lastIndex;
        this.regexp.lastIndex = 0;
      }
      // no match: str untouched (it may be a non-string)
      return lastEnd ? out + str.slice(lastEnd) : str;
    }
  }

  const parseFormatStr = (formatStr) => {
    const trimmed = formatStr.trim();
    let formatName = trimmed.toLowerCase();
    const formatOptions = {};
    const openIdx = trimmed.indexOf('(');
    if (openIdx > -1) {
      formatName = trimmed.slice(0, openIdx).toLowerCase().trim();

      const closeIdx = trimmed.lastIndexOf(')');
      const optStr =
        closeIdx > openIdx ? trimmed.slice(openIdx + 1, closeIdx) : trimmed.slice(openIdx + 1);

      // extra for currency
      if (formatName === 'currency' && !optStr.includes(':')) {
        if (!formatOptions.currency) formatOptions.currency = optStr.trim();
      } else if (formatName === 'relativetime' && !optStr.includes(':')) {
        if (!formatOptions.range) formatOptions.range = optStr.trim();
      } else {
        const opts = optStr.split(';');

        opts.forEach((opt) => {
          if (opt) {
            const [key, ...rest] = opt.split(':');
            const val = rest
              .join(':')
              .trim()
              .replace(/^'+|'+$/g, ''); // trim and replace ''

            const trimmedKey = key.trim();

            if (!formatOptions[trimmedKey]) formatOptions[trimmedKey] = val;
            if (val === 'false') formatOptions[trimmedKey] = false;
            if (val === 'true') formatOptions[trimmedKey] = true;
            if (!isNaN(val) && val.trim() !== '') formatOptions[trimmedKey] = parseFloat(val);
          }
        });
      }
    }

    return {
      formatName,
      formatOptions,
    };
  };

  // The cache key holds the options of the t() call, and so its other interpolated values: a
  // formatter is kept for each new one. Without a limit, a long running process that formats ever
  // new amounts, dates or names keeps them all (#2227).
  const cachedFormattersLimit = 1000;

  const createCachedFormatter = (fn) => {
    const cache = new Map();
    return (v, l, o) => {
      let optForCache = o;
      // the value to format is passed to the formatter, not built into it: one formatter serves
      // every value (#2492). Other values of the call stay in the key.
      if (o?.interpolationkey && o[o.interpolationkey] !== undefined) {
        optForCache = { ...o, [o.interpolationkey]: undefined };
      }
      let key;
      try {
        key = l + JSON.stringify(optForCache);
      } catch (e) {
        // options are not serializable (e.g. BigInt or circular values): format without the cache
        return fn(getCleanedCode(l), o)(v);
      }
      let frm = cache.get(key);
      if (!frm) {
        frm = fn(getCleanedCode(l), o);
        // forget the oldest formatter, which is made again if it is needed
        if (cache.size >= cachedFormattersLimit) cache.delete(cache.keys().next().value);
        cache.set(key, frm);
      }
      return frm(v);
    };
  };

  const createNonCachedFormatter = (fn) => (v, l, o) => fn(getCleanedCode(l), o)(v);

  class Formatter {
    constructor(options = {}) {
      this.logger = baseLogger.create('formatter');
      this.options = options;
      this.init(options);
    }

    init(services, options = { interpolation: {} }) {
      // the instance's logger (the constructor runs init() with the options instead of the services)
      if (services?.logger?.create) this.logger = services.logger.create('formatter');
      this.formatSeparator = options.interpolation.formatSeparator || ',';
      const cf = options.cacheInBuiltFormats ? createCachedFormatter : createNonCachedFormatter;
      this.formats = {
        number: cf((lng, opt) => {
          const formatter = new Intl.NumberFormat(lng, { ...opt });
          return (val) => formatter.format(val);
        }),
        currency: cf((lng, opt) => {
          const formatter = new Intl.NumberFormat(lng, { ...opt, style: 'currency' });
          return (val) => formatter.format(val);
        }),
        datetime: cf((lng, opt) => {
          const formatter = new Intl.DateTimeFormat(lng, { ...opt });
          return (val) => formatter.format(val);
        }),
        relativetime: cf((lng, opt) => {
          const formatter = new Intl.RelativeTimeFormat(lng, { ...opt });
          return (val) => formatter.format(val, opt.range || 'day');
        }),
        list: cf((lng, opt) => {
          const formatter = new Intl.ListFormat(lng, { ...opt });
          return (val) => formatter.format(val);
        }),
      };
    }

    add(name, fc) {
      this.formats[name.toLowerCase().trim()] = fc;
    }

    addCached(name, fc) {
      this.formats[name.toLowerCase().trim()] = createCachedFormatter(fc);
    }

    format(value, format, lng, options = {}) {
      if (!format) return value;
      if (value == null) return value;
      const formats = splitFormats(format, this.formatSeparator);

      const result = formats.reduce((mem, f) => {
        const { formatName, formatOptions } = parseFormatStr(f);

        if (this.formats[formatName]) {
          let formatted = mem;
          try {
            // options passed explicit for that formatted value
            const valOptions = options?.formatParams?.[options.interpolationkey] || {};

            // language
            const l = valOptions.locale || valOptions.lng || options.locale || options.lng || lng;

            formatted = this.formats[formatName](mem, l, {
              ...formatOptions,
              ...options,
              ...valOptions,
            });
          } catch (error) {
            this.logger.warn(error);
          }
          return formatted;
        } else {
          this.logger.warn(`there was no format function for ${formatName}`);
        }
        return mem;
      }, value);

      return result;
    }
  }

  // A failed load stays in the state, so it is not read again until a reload. Languages and namespaces can
  // come from requests (a server's language detection, i18next-http-middleware's getResourcesHandler), so
  // only the most recent failures stay: one entry per made-up value would grow without end.
  const maxFailedLoads = 1000;

  const removePending = (q, name) => {
    if (q.pending[name] !== undefined) {
      delete q.pending[name];
      q.pendingCount--;
    }
  };

  class Connector extends EventEmitter {
    constructor(backend, store, services, options = {}) {
      super();

      this.backend = backend;
      this.store = store;
      this.services = services;
      this.languageUtils = services.languageUtils;
      this.options = options;
      this.logger = (services.logger || baseLogger).create('backendConnector');

      this.waitingReads = [];
      this.maxParallelReads = options.maxParallelReads || 10;
      this.readingCalls = 0;

      this.maxRetries = options.maxRetries >= 0 ? options.maxRetries : 5;
      this.retryTimeout = options.retryTimeout >= 1 ? options.retryTimeout : 350;

      this.state = {};
      this.failed = new Set();
      this.queue = [];

      this.backend?.init?.(services, options.backend, options);
      this.callbackApi = callbackApiOf(this.backend);
      if (
        this.backend &&
        this.callbackApi === undefined &&
        (this.backend.read || this.backend.create)
      ) {
        this.logger.deprecate(
          'backend: set callbackApi to declare the calling convention (true: read(language, namespace, callback) and create(languages, namespace, key, fallbackValue, callback, options); false: both return a promise or a value); guessing it from the number of parameters is deprecated',
        );
      }
    }

    queueLoad(languages, namespaces, options, callback) {
      // find what needs to be loaded
      const toLoad = {};
      const pending = {};
      const toLoadLanguages = {};
      const toLoadNamespaces = {};

      languages.forEach((lng) => {
        let hasAllNamespaces = true;

        namespaces.forEach((ns) => {
          const name = `${lng}|${ns}`;

          if (!options.reload && this.store.hasResourceBundle(lng, ns)) {
            this.state[name] = 2; // loaded
          } else if (!options.reload && this.state[name] < 0) ; else if (this.state[name] === 1) {
            if (pending[name] === undefined) pending[name] = true;
          } else {
            this.state[name] = 1; // pending

            hasAllNamespaces = false;

            if (pending[name] === undefined) pending[name] = true;
            if (toLoad[name] === undefined) toLoad[name] = true;
            if (toLoadNamespaces[ns] === undefined) toLoadNamespaces[ns] = true;
          }
        });

        if (!hasAllNamespaces) toLoadLanguages[lng] = true;
      });

      if (Object.keys(toLoad).length || Object.keys(pending).length) {
        this.queue.push({
          pending,
          pendingCount: Object.keys(pending).length,
          loaded: {},
          errors: [],
          callback,
        });
      }

      return {
        toLoad: Object.keys(toLoad),
        pending: Object.keys(pending),
        toLoadLanguages: Object.keys(toLoadLanguages),
        toLoadNamespaces: Object.keys(toLoadNamespaces),
      };
    }

    loaded(name, err, data) {
      const s = name.split('|');
      const lng = s[0];
      const ns = s[1];

      if (err) this.emit('failedLoading', lng, ns, err);

      if (!err && data) {
        this.store.addResourceBundle(lng, ns, data, undefined, undefined, { skipCopy: true });
      }

      // set loaded
      this.state[name] = err ? -1 : 2;
      if (err && data) this.state[name] = 0;
      this.failed.delete(name);
      if (err) {
        this.failed.add(name);
        if (this.failed.size > maxFailedLoads) {
          const oldest = this.failed.values().next().value;
          this.failed.delete(oldest);
          // forget it unless it is being read again: a later load reads it again
          if (this.state[oldest] < 1) delete this.state[oldest];
        }
      }

      // consolidated loading done in this run - only emit once for a loaded namespace
      const loaded = {};
      // an error thrown by a callback: the other callbacks and the loaded event still run, then it is thrown on
      const thrown = [];

      // callback if ready
      this.queue.forEach((q) => {
        pushPath(q.loaded, [lng], ns);
        removePending(q, name);

        if (err) q.errors.push(err);

        if (q.pendingCount === 0 && !q.done) {
          // only do once per loaded -> this.emit('loaded', q.loaded);
          Object.keys(q.loaded).forEach((l) => {
            if (!Object.prototype.hasOwnProperty.call(loaded, l)) loaded[l] = {};
            const loadedKeys = q.loaded[l];
            if (loadedKeys.length) {
              loadedKeys.forEach((n) => {
                if (loaded[l][n] === undefined) loaded[l][n] = true;
              });
            }
          });

          q.done = true;
          try {
            if (q.errors.length) {
              q.callback(q.errors);
            } else {
              q.callback();
            }
          } catch (e) {
            thrown.push(e);
          }
        }
      });

      // remove done load requests
      this.queue = this.queue.filter((q) => !q.done);

      // emit consolidated loaded event
      this.emit('loaded', loaded);

      if (thrown.length) throw thrown[0];
    }

    read(lng, ns, fcName, tried = 0, wait = this.retryTimeout, callback) {
      if (!lng.length) return callback(null, {}); // noting to load

      // Limit parallelism of calls to backend
      // This is needed to prevent trying to open thousands of
      // sockets or file descriptors, which can cause failures
      // and actually make the entire process take longer.
      if (this.readingCalls >= this.maxParallelReads) {
        this.waitingReads.push({ lng, ns, fcName, tried, wait, callback });
        return;
      }
      this.readingCalls++;

      const resolver = (err, data) => {
        this.readingCalls--;
        if (this.waitingReads.length > 0) {
          const next = this.waitingReads.shift();
          this.read(next.lng, next.ns, next.fcName, next.tried, next.wait, next.callback);
        }
        if (err && data /* = retryFlag */ && tried < this.maxRetries) {
          setTimeout(() => {
            this.read(lng, ns, fcName, tried + 1, wait * 2, callback);
          }, wait);
          return;
        }
        callback(err, data);
      };

      const fc = this.backend[fcName].bind(this.backend);
      if (this.callbackApi === false || (this.callbackApi === undefined && fc.length === 2)) {
        // no callback
        let r;
        try {
          r = fc(lng, ns);
        } catch (err) {
          resolver(err);
          return;
        }
        // outside the try and not with .catch(): an error thrown by the callback must not call the resolver again
        if (r && typeof r.then === 'function') {
          // promise
          r.then((data) => resolver(null, data), resolver);
        } else {
          // sync
          resolver(null, r);
        }
        return;
      }

      // normal with callback
      return fc(lng, ns, resolver);
    }

    prepareLoading(languages, namespaces, options = {}, callback) {
      if (!this.backend) {
        this.logger.warn('No backend was added via i18next.use. Will not load resources.');
        return callback && callback();
      }

      if (isString(languages)) languages = this.languageUtils.toResolveHierarchy(languages);
      if (isString(namespaces)) namespaces = [namespaces];

      const toLoad = this.queueLoad(languages, namespaces, options, callback);
      if (!toLoad.toLoad.length) {
        if (!toLoad.pending.length) callback(); // nothing to load and no pendings...callback now
        return null; // pendings will trigger callback
      }

      // A synchronous backend calls back inside loadOne, so an error thrown by a callback or a loaded
      // listener lands here: the other namespaces are still read, then the first error is thrown on
      let thrown;
      toLoad.toLoad.forEach((name) => {
        try {
          this.loadOne(name);
        } catch (e) {
          if (!thrown) thrown = { error: e };
        }
      });
      if (thrown) throw thrown.error;
    }

    load(languages, namespaces, callback) {
      this.prepareLoading(languages, namespaces, {}, callback);
    }

    reload(languages, namespaces, callback) {
      this.prepareLoading(languages, namespaces, { reload: true }, callback);
    }

    loadOne(name, prefix = '') {
      const s = name.split('|');
      const lng = s[0];
      const ns = s[1];

      this.read(lng, ns, 'read', undefined, undefined, (err, data) => {
        if (err) this.logger.warn(`${prefix}loading namespace ${ns} for language ${lng} failed`, err);
        if (!err && data)
          this.logger.log(`${prefix}loaded namespace ${ns} for language ${lng}`, data);

        this.loaded(name, err, data);
      });
    }

    // hasLoadedNamespace: the check of the calling instance; the connector (and its services) is shared with all clones,
    // so a direct call without it checks the newest clone, or the instance that created the connector
    saveMissing(
      languages,
      namespace,
      key,
      fallbackValue,
      isUpdate,
      options = {},
      clb = () => {},
      hasLoadedNamespace = this.newestCloneHasLoadedNamespace ||
        this.services?.utils?.hasLoadedNamespace,
    ) {
      if (hasLoadedNamespace && !hasLoadedNamespace(namespace)) {
        this.logger.warn(
          `did not save key "${key}" as the namespace "${namespace}" was not yet loaded`,
          'This means something IS WRONG in your setup. You access the t function before i18next.init / i18next.loadNamespace / i18next.changeLanguage was done. Wait for the callback or Promise to resolve before accessing it!!!',
        );
        return;
      }

      // ignore non valid keys
      if (key === undefined || key === null || key === '') return;

      if (this.backend?.create) {
        const opts = {
          ...options,
          isUpdate,
        };
        const fc = this.backend.create.bind(this.backend);
        if (this.callbackApi === false || (this.callbackApi === undefined && fc.length < 6)) {
          // no callback
          try {
            let r;
            if (this.callbackApi === false || fc.length === 5) {
              // future callback-less api for i18next-locize-backend
              r = fc(languages, namespace, key, fallbackValue, opts);
            } else {
              r = fc(languages, namespace, key, fallbackValue);
            }
            if (r && typeof r.then === 'function') {
              // promise
              r.then((data) => clb(null, data)).catch(clb);
            } else {
              // sync
              clb(null, r);
            }
          } catch (err) {
            clb(err);
          }
        } else {
          // normal with callback
          fc(languages, namespace, key, fallbackValue, clb /* unused callback */, opts);
        }
      }

      // write to store to avoid resending
      if (!languages || !languages[0]) return;
      this.store.addResource(languages[0], namespace, key, fallbackValue);
    }
  }

  const get = () => ({
    debug: false,
    initAsync: true,

    ns: ['translation'],
    defaultNS: ['translation'],
    fallbackLng: false, // string, array, object or function; 'dev' only when set
    fallbackNS: false, // string or array of namespaces

    supportedLngs: false, // array with supported languages
    nonExplicitSupportedLngs: false,
    load: 'all', // | currentOnly | languageOnly
    preload: false, // array with preload languages

    keySeparator: '.',
    nsSeparator: ':',
    pluralSeparator: '_',
    contextSeparator: '_',

    // Selector API runtime mode. Mirrors the TypeOptions `enableSelector` flag.
    // - false / true / 'optimize': legacy rule — only a leading *secondary* namespace
    //   in a multi-element ns array is rewritten as a namespace prefix (v25.8.19)
    // - 'strict': always treat path[0] as a namespace prefix when it matches the
    //   scope's namespace list, including the primary and single-ns hooks.
    //   Pairs with `NsResource` dropping its flattened-primary union at the type
    //   level. Opt-in; default behavior is unchanged.
    enableSelector: false,

    partialBundledLanguages: false, // allow bundling certain languages that are not remotely fetched
    saveMissing: false, // enable to send missing values
    updateMissing: false, // enable to update default values if different from translated value (only useful on initial development, or when keeping code as source of truth)
    saveMissingTo: 'fallback', // 'current' || 'all'
    saveMissingPlurals: true, // will save all forms not only singular key
    missingKeyHandler: false, // function(lng, ns, key, fallbackValue) -> override if prefer on handling
    missingInterpolationHandler: false, // function(str, match)

    postProcess: false, // string or array of postProcessor names
    postProcessPassResolved: false, // pass resolved object into 'options.i18nResolved' for postprocessor
    returnNull: false, // allows null value as valid translation
    returnEmptyString: false, // an empty string falls back like a missing value
    returnObjects: false,
    joinArrays: false, // or string to join array
    returnedObjectHandler: false, // function(key, value, options) triggered if key returns object but returnObjects is set to false
    parseMissingKeyHandler: false, // function(key) parsed a key that was not found in t() before returning
    appendNamespaceToMissingKey: false,
    appendNamespaceToCIMode: false,
    overloadTranslationOptionHandler: (args) => {
      let ret = {};
      if (typeof args[1] === 'object') ret = args[1];
      if (isString(args[1])) ret.defaultValue = args[1];
      if (isString(args[2])) ret.tDescription = args[2];
      if (typeof args[2] === 'object' || typeof args[3] === 'object') {
        const options = args[3] || args[2];
        Object.keys(options).forEach((key) => {
          ret[key] = options[key];
        });
      }
      return ret;
    },
    interpolation: {
      escapeValue: true,
      prefix: '{{',
      suffix: '}}',
      formatSeparator: ',',
      // unescapeSuffix: '',
      unescapePrefix: '-',

      nestingPrefix: '$t(',
      nestingSuffix: ')',
      nestingOptionsSeparator: ',',
      // defaultVariables: undefined // object that can have values to interpolate on - extends passed in interpolation data
      maxReplaces: 1000, // max replaces to prevent endless loop
      skipOnVariables: true,
    },
    cacheInBuiltFormats: true,
  });

  const transformOptions = (options) => {
    // create namespace object if namespace is passed in as string
    if (isString(options.ns)) options.ns = [options.ns];
    if (isString(options.fallbackLng)) options.fallbackLng = [options.fallbackLng];
    if (isString(options.fallbackNS)) options.fallbackNS = [options.fallbackNS];

    // extend supportedLngs with cimode
    if (options.supportedLngs && !options.supportedLngs.includes('cimode')) {
      options.supportedLngs = options.supportedLngs.concat(['cimode']);
    }

    return options;
  };

  const noop = () => {};

  // defaults under the given options, with the interpolation options merged one level deep
  const withDefaults = (options) => {
    const defOpts = get();
    const merged = { ...defOpts, ...options };
    merged.interpolation = { ...defOpts.interpolation, ...options.interpolation }; // do not use reference
    if (typeof merged.overloadTranslationOptionHandler !== 'function') {
      merged.overloadTranslationOptionHandler = defOpts.overloadTranslationOptionHandler;
    }
    return merged;
  };

  // The language codes the user configured at init() (supportedLngs, a fallbackLng that is not a function,
  // preload, the languages in resources): changeLanguage(), loadLanguages(), loadResources() and reloadResources()
  // take them whatever their shape, and loadLanguages() keeps them in preload.
  // Taken from the options as passed, so neither loadLanguages() (it extends preload) nor added resources, nor
  // a fallbackLng function that returns the code it gets, can make an outside code count as configured.
  const configuredLanguageCodes = (options) => {
    const codes = [].concat(options.supportedLngs || [], options.preload || []);
    codes.push(...Object.keys(options.resources || {}));
    const fallbackLng = options.fallbackLng;
    if (isString(fallbackLng) || Array.isArray(fallbackLng)) codes.push(...[].concat(fallbackLng));
    else if (fallbackLng && typeof fallbackLng === 'object') {
      Object.keys(fallbackLng).forEach((code) => {
        if (code !== 'default') codes.push(code);
        codes.push(...[].concat(fallbackLng[code]));
      });
    }
    return codes;
  };

  // A code from lng, changeLanguage(), a detector, loadLanguages(), loadResources() or reloadResources() with
  // another shape than isSafeLanguageCode() allows is refused unless it is configured: apps put the language into
  // <html lang>, URLs and file paths.
  const isRefusedLanguageCode = (i18n, code) => {
    if (!isString(code) || isSafeLanguageCode(code) || i18n.configuredLngs?.has(code)) return false;
    i18n.logger.once(
      `lng:${code}`,
      'warn',
      `refused the language code '${code.slice(0, 64)}' from lng, changeLanguage(), the language detector, loadLanguages(), loadResources() or reloadResources(): it is not configured and has other characters than letters, digits, '-', '_', '@' and '.' (or '..', or more than 128). List it in supportedLngs to use it`,
    );
    return true;
  };

  // loadLanguages() adds the codes it gets to preload, and codes can come from requests: only the most recent
  // codes it added stay, like the failed loads in the BackendConnector. The codes init() got always stay.
  const maxAddedLanguages = 1000;

  const keepRecentAddedLanguages = (i18n, preload) => {
    const added = preload.filter((code) => !i18n.configuredLngs?.has(code));
    if (added.length <= maxAddedLanguages) return preload;
    const dropped = new Set(added.slice(0, added.length - maxAddedLanguages));
    return preload.filter((code) => !dropped.has(code));
  };

  // Adds a language and the languages it falls back to, once each and without cimode, to the list to load.
  const appendHierarchy = (i18n, toLoad, lng) => {
    if (!lng || lng === 'cimode') return;
    i18n.services.languageUtils.toResolveHierarchy(lng).forEach((l) => {
      if (l !== 'cimode' && !toLoad.includes(l)) toLoad.push(l);
    });
  };

  // Binds the member functions of the given class instance so that they can be
  // destructured or used as callbacks.
  const bindMemberFunctions = (inst) => {
    const mems = Object.getOwnPropertyNames(Object.getPrototypeOf(inst));
    mems.forEach((mem) => {
      if (typeof inst[mem] === 'function') {
        inst[mem] = inst[mem].bind(inst);
      }
    });
  };

  class I18n extends EventEmitter {
    constructor(options = {}, callback) {
      super();

      // the options as the user passed them, to tell "not set" from a default; this.options has the
      // defaults merged in from the start, so getFixedT() and the options work before init()
      this.userOptions = transformOptions(options);
      this.options = withDefaults(this.userOptions);
      // post-processors registered with use(); a clone's registry inherits its parent's
      this.services = { postProcessors: Object.create(null) };
      // each instance logs through its own logger (a clone through its parent's); init() sets it up again
      // with the logger module, until then it logs to the console with the options given here
      this.logger = new Logger(null, this.options);
      this.modules = { external: [] };

      bindMemberFunctions(this);

      if (callback && !this.isInitialized && !options.isClone) {
        // https://github.com/i18next/i18next/issues/879
        // the user's own initAsync: the defaults merged above always have it true
        if (!this.userOptions.initAsync) {
          this.init(options, callback);
          return this;
        }
        setTimeout(() => {
          this.init(options, callback);
        }, 0);
      }
    }

    init(options = {}, callback) {
      this.isInitializing = true;
      if (typeof options === 'function') {
        callback = options;
        options = {};
      }

      if (options.defaultNS == null && options.ns) {
        if (isString(options.ns)) {
          options.defaultNS = options.ns;
        } else if (!options.ns.includes('translation')) {
          options.defaultNS = options.ns[0];
        }
      }

      transformOptions(options);
      // what the user set, in createInstance() or here
      const userOptions = { ...this.userOptions, ...options };
      this.options = withDefaults({ ...this.options, ...options });
      if (userOptions.keySeparator !== undefined) {
        this.options.userDefinedKeySeparator = userOptions.keySeparator;
      }
      if (userOptions.nsSeparator !== undefined) {
        this.options.userDefinedNsSeparator = userOptions.nsSeparator;
      }
      // a clone gets its parent's from cloneInstance(), with its own options added there: its init() options
      // are the parent's, whose inline resources are the live store
      if (!this.options.isClone) {
        this.configuredLngs = new Set([
          ...(this.configuredLngs || []),
          ...configuredLanguageCodes(userOptions),
        ]);
      }

      const createClassOnDemand = (ClassOrObject) => {
        if (!ClassOrObject) return null;
        if (typeof ClassOrObject === 'function') return new ClassOrObject();
        return ClassOrObject;
      };

      // init services
      if (!this.options.isClone) {
        this.logger.init(createClassOnDemand(this.modules.logger), this.options);
        const { logger } = this;
        this.pendingWarnings?.forEach((msg) => this.logger.warn(msg));
        this.pendingWarnings = undefined;

        let formatter;
        if (this.modules.formatter) {
          formatter = this.modules.formatter;
        } else {
          formatter = Formatter;
        }

        const lu = new LanguageUtil(this.options, logger);

        // if (this.options.resources) {
        //   Object.keys(this.options.resources).forEach((lng) => {
        //     const fLng = lu.formatLanguageCode(lng);
        //     if (fLng !== lng) {
        //       this.options.resources[fLng] = this.options.resources[lng];
        //       delete this.options.resources[lng];
        //       this.logger.warn(`init: lng in resource is not valid, mapping ${lng} to ${fLng}`);
        //     }
        //   })
        // }

        this.store = new ResourceStore(this.options.resources, this.options, logger);

        const s = this.services;
        s.logger = logger;
        s.resourceStore = this.store;
        s.languageUtils = lu;
        s.pluralResolver = new PluralResolver(lu, { prepend: this.options.pluralSeparator }, logger);

        if (formatter) {
          s.formatter = createClassOnDemand(formatter);
          if (s.formatter.init) s.formatter.init(s, this.options);
          this.options.interpolation.format = s.formatter.format.bind(s.formatter);
        }

        s.interpolator = new Interpolator(this.options, logger);
        s.utils = {
          hasLoadedNamespace: this.hasLoadedNamespace.bind(this),
          // lets a backend refresh its bundles (reloadInterval) without driving the backendConnector
          reloadResources: this.reloadResources.bind(this)
        };

        s.backendConnector = new Connector(
          createClassOnDemand(this.modules.backend),
          s.resourceStore,
          s,
          this.options,
        );
        // pipe events from backendConnector
        s.backendConnector.on('*', (event, ...args) => {
          this.emit(event, ...args);
        });

        if (this.modules.languageDetector) {
          s.languageDetector = createClassOnDemand(this.modules.languageDetector);
          if (s.languageDetector.init) s.languageDetector.init(s, this.options.detection, this.options);
          if (s.languageDetector.async && callbackApiOf(s.languageDetector) === undefined) {
            this.logger.deprecate(
              'languageDetector: set callbackApi to declare how the async detect() answers (true: detect(callback); false: detect() returns a promise); guessing it from the number of parameters is deprecated',
            );
          }
        }

        if (this.modules.i18nFormat) {
          s.i18nFormat = createClassOnDemand(this.modules.i18nFormat);
          if (s.i18nFormat.init) s.i18nFormat.init(this);
        }

        this.translator = new Translator(this.services, this.options);
        // pipe events from translator
        this.translator.on('*', (event, ...args) => {
          this.emit(event, ...args);
        });

        this.modules.external.forEach(m => {
          if (m.init) m.init(this);
        });
      }

      this.format = this.options.interpolation.format;
      if (!callback) callback = noop;

      if (this.options.fallbackLng && !this.services.languageDetector && !this.options.lng) {
        const codes = this.services.languageUtils.getFallbackCodes(this.options.fallbackLng);
        if (codes.length > 0 && codes[0] !== 'dev') this.options.lng = codes[0];
      }
      if (!this.services.languageDetector && !this.options.lng) {
        this.logger.warn('init: no languageDetector is used and no lng is defined');
      }

      // append api
      const storeApi = [
        'getResource',
        'hasResourceBundle',
        'getResourceBundle',
        'getDataByLanguage',
      ];
      storeApi.forEach(fcName => {
        this[fcName] = (...args) => this.store[fcName](...args);
      });
      const storeApiChained = [
        'addResource',
        'addResources',
        'addResourceBundle',
        'removeResourceBundle',
      ];
      storeApiChained.forEach(fcName => {
        this[fcName] = (...args) => {
          this.store[fcName](...args);
          return this;
        };
      });

      const deferred = defer();

      const load = () => {
        const finish = (err, t) => {
          this.isInitializing = false;
          if (this.isInitialized && !this.initializedStoreOnce) this.logger.warn('init: i18next is already initialized. You should call init just once!');
          this.isInitialized = true;
          if (!this.options.isClone) this.logger.log('initialized', this.options);
          this.emit('initialized', this.options);

          deferred.resolve(t); // not rejecting on err (as err is only a loading translation failed warning)
          callback(err, t);
        };
        // fix for use cases when calling changeLanguage before finished to initialized (i.e. https://github.com/i18next/i18next/issues/1552)
        // also covers cloneInstance race where deferred load() would overwrite a pending changeLanguage (https://github.com/i18next/i18next/issues/2422)
        if ((this.languages || this.isLanguageChangingTo) && !this.isInitialized) return finish(null, this.t.bind(this));
        this.changeLanguage(this.options.lng, finish);
      };

      if (this.options.resources || !this.options.initAsync) {
        load();
      } else {
        setTimeout(load, 0);
      }

      return deferred;
    }

    loadResources(language, callback = noop) {
      let usedCallback = callback;
      // a refused code is not read: the current language is loaded instead, as without a language
      const usedLng = isString(language) && !isRefusedLanguageCode(this, language) ? language : this.language;
      if (typeof language === 'function') usedCallback = language;

      if (!this.options.resources || this.options.partialBundledLanguages) {
        if (usedLng?.toLowerCase() === 'cimode' && (!this.options.preload || this.options.preload.length === 0)) return usedCallback(); // avoid loading resources for cimode

        const toLoad = [];

        const append = (lng) => appendHierarchy(this, toLoad, lng);

        if (!usedLng) {
          // at least load fallbacks in this case
          const fallbacks = this.services.languageUtils.getFallbackCodes(this.options.fallbackLng);
          fallbacks.forEach(l => append(l));
        } else {
          append(usedLng);
        }

        this.options.preload?.forEach?.(l => append(l));

        this.services.backendConnector.load(toLoad, this.options.ns, (e) => {
          if (!e && !this.resolvedLanguage && this.language) this.setResolvedLanguage(this.language);
          usedCallback(e);
        });
      } else {
        usedCallback(null);
      }
    }

    reloadResources(lngs, ns, callback) {
      const deferred = defer();
      if (typeof lngs === 'function') {
        callback = lngs;
        lngs = undefined;
      }
      if (typeof ns === 'function') {
        callback = ns;
        ns = undefined;
      }
      // without languages: the current ones and every language the backend loaded or tried to load for this
      // instance and its clones (they share the connector), so a periodic reload of a backend also covers the
      // languages a clone loaded on demand
      if (!lngs) {
        const requested = Object.keys(this.services.backendConnector.state).map((name) => name.split('|')[0]);
        lngs = [...new Set([...(this.languages || []), ...requested])].filter((l) => l !== 'cimode');
      } else if (isString(lngs)) {
        // a code passed in goes to the backend as it is: refused as in loadLanguages()
        if (isRefusedLanguageCode(this, lngs)) lngs = [];
      } else {
        lngs = lngs.filter((l) => !isRefusedLanguageCode(this, l));
      }
      if (!ns) ns = this.options.ns;
      if (!callback) callback = noop;
      this.services.backendConnector.reload(lngs, ns, err => {
        deferred.resolve(); // not rejecting on err (as err is only a loading translation failed warning)
        callback(err);
      });
      return deferred;
    }

    use(module) {
      if (!module) throw new Error('You are passing an undefined module! Please check the object you are passing to i18next.use()')
      if (!module.type) throw new Error('You are passing a wrong module! Please check the object you are passing to i18next.use()')

      // a second backend, detector, i18nFormat or formatter replaces the first one
      const setModule = (type) => {
        if (this.modules[type] && this.modules[type] !== module) {
          const msg = `use: this ${type} replaces the ${type} passed to an earlier use() call; only one ${type} is used per instance`;
          // use() mostly runs before init() has set up the logger (and debug), so the warning waits for init()
          if (this.isInitializing || this.isInitialized) this.logger.warn(msg);
          else (this.pendingWarnings = this.pendingWarnings || []).push(msg);
        }
        this.modules[type] = module;
      };

      if (module.type === 'backend') {
        setModule('backend');
      }

      if (module.type === 'logger' || (module.log && module.warn && module.error)) {
        this.modules.logger = module;
      }

      if (module.type === 'languageDetector') {
        setModule('languageDetector');
      }

      if (module.type === 'i18nFormat') {
        setModule('i18nFormat');
      }

      if (module.type === 'postProcessor') {
        this.services.postProcessors[module.name] = module;
      }

      if (module.type === 'formatter') {
        setModule('formatter');
      }

      if (module.type === '3rdParty') {
        this.modules.external.push(module);
      }

      return this;
    }

    // puts server-rendered resources into the store and switches to the server's language, each once
    // (react-i18next useSSR, next-i18next). Sets the same flags those wrote directly before.
    hydrate(resources, lng) {
      // a clone shares its parent's store (one clone per request on a server): like useSSR, leave it alone
      if (this.options.isClone) return this;
      if (!this.services.resourceStore) {
        this.logger.warn('hydrate: call init() first, the instance has no resource store yet');
        return this;
      }
      if (resources && !this.initializedStoreOnce) {
        this.services.resourceStore.data = resources;
        // add the namespaces, so a language change loads all of them
        Object.values(resources).forEach((lngResources) => {
          Object.keys(lngResources).forEach((ns) => {
            if (!this.options.ns.includes(ns)) this.options.ns.push(ns);
          });
        });
        this.initializedStoreOnce = true;
        this.isInitialized = true;
      }
      if (lng && !this.initializedLanguageOnce) {
        this.changeLanguage(lng);
        this.initializedLanguageOnce = true;
      }
      return this;
    }

    setResolvedLanguage(l) {
      if (!l || !this.languages) return;
      if (['cimode', 'dev'].includes(l)) return;
      for (let li = 0; li < this.languages.length; li++) {
        const lngInLngs = this.languages[li];
        if (['cimode', 'dev'].includes(lngInLngs)) continue;
        if (this.store.hasLanguageSomeTranslations(lngInLngs)) {
          this.resolvedLanguage = lngInLngs;
          break;
        }
      }
      if (!this.resolvedLanguage && !this.languages.includes(l) && this.store.hasLanguageSomeTranslations(l)) {
        this.resolvedLanguage = l;
        this.languages.unshift(l);
      }
    }

    changeLanguage(lng, callback) {
      this.isLanguageChangingTo = lng;
      const deferred = defer();
      this.emit('languageChanging', lng);

      const setLngProps = (l) => {
        this.language = l;
        this.languages = this.services.languageUtils.toResolveHierarchy(l);
        // find the first language resolved language
        this.resolvedLanguage = undefined;
        this.setResolvedLanguage(l);
      };

      const done = (err, l) => {
        if (l) {
          if (this.isLanguageChangingTo === lng) {
            setLngProps(l);
            this.translator.changeLanguage(l);
            this.isLanguageChangingTo = undefined;
            this.emit('languageChanged', l);
            this.logger.log('languageChanged', l);
          }
        } else {
          this.isLanguageChangingTo = undefined;
        }

        deferred.resolve((...args) => this.t(...args));
        if (callback) callback(err, (...args) => this.t(...args));
      };

      const setLng = lngs => {
        // if detected lng is falsy, set it to empty array, to make sure at least the fallbackLng will be used
        if (!lng && !lngs && this.services.languageDetector) lngs = [];
        // a refused code is skipped like an unsupported one: the detector's next code, else the fallback
        // language, else none (fallbackLng: false leaves the language unset). With supportedLngs the input is
        // matched as before ('de-DE;q=0.9' gives 'de'); only an unsafe match is refused, which only
        // nonExplicitSupportedLngs can return ('de-<x>' for a supported 'de')
        const { supportedLngs } = this.options;
        if (lngs && !supportedLngs) {
          const accepted = [].concat(lngs).filter((c) => !isRefusedLanguageCode(this, c));
          if (accepted.length < [].concat(lngs).length) lngs = accepted;
        }
        // depending on API in detector lng can be a string (old) or an array of languages ordered in priority
        const fl = isString(lngs) ? lngs : lngs && lngs[0];
        let l = this.store.hasLanguageSomeTranslations(fl) ? fl : this.services.languageUtils.getBestMatchFromCodes(isString(lngs) ? [lngs] : lngs);
        if (supportedLngs && isRefusedLanguageCode(this, l)) l = this.services.languageUtils.getBestMatchFromCodes([]);

        if (l) {
          if (!this.language) {
            setLngProps(l);
          }
          if (!this.translator.language) this.translator.changeLanguage(l);

          this.services.languageDetector?.cacheUserLanguage?.(l);
        }

        this.loadResources(l, err => {
          done(err, l);
        });
      };

      if (!lng && this.services.languageDetector && !this.services.languageDetector.async) {
        setLng(this.services.languageDetector.detect());
      } else if (!lng && this.services.languageDetector && this.services.languageDetector.async) {
        const callbackApi = callbackApiOf(this.services.languageDetector);
        if (callbackApi === false || (callbackApi === undefined && this.services.languageDetector.detect.length === 0)) {
          this.services.languageDetector.detect().then(setLng);
        } else {
          this.services.languageDetector.detect(setLng);
        }
      } else {
        setLng(lng);
      }

      return deferred;
    }

    // `fixedOpts` (optional 4th arg) carries options that are tied to the
    // bound t function rather than to the resolution of any single call:
    //
    //   - `scopeNs?: string[]`
    //       Full namespace list the bound t was created for (e.g. the array
    //       passed to `useTranslation(['nsA','nsB'])`). Used *only* by the
    //       selector path to decide whether `path[0]` should be rewritten as
    //       a namespace prefix. Resolution semantics are unchanged: the bound
    //       `ns` (a single primary string) still drives `Translator.translate`.
    //       This decouples selector ns-detection from resolution scope so a
    //       react-i18next hook called with multiple namespaces can route
    //       `t($ => $.secondary.foo)` correctly *without* turning every
    //       `t('foo')` lookup into a multi-ns fallback chain.
    //       See the v25.8.19 selector rule in `src/selector.js`.
    getFixedT(lng, ns, keyPrefix, fixedOpts) {
      const scopeNs = fixedOpts?.scopeNs;
      const fixedT = (key, opts, ...rest) => {
        let o;
        if (typeof opts !== 'object') {
          o = this.options.overloadTranslationOptionHandler([key, opts].concat(rest));
        } else {
          o = { ...opts };
        }

        o.lng = o.lng || fixedT.lng;
        o.lngs = o.lngs || fixedT.lngs;
        // Detect per-call explicit `ns` BEFORE auto-filling from fixedT.ns, so the
        // selector can prefer call-level ns over the bound scopeNs.
        const explicitCallNs = o.ns !== undefined && o.ns !== null;
        o.ns = o.ns || fixedT.ns;
        if (o.keyPrefix !== '') o.keyPrefix = o.keyPrefix || keyPrefix || fixedT.keyPrefix;

        // keysFromSelector must be called after o.ns is resolved above, so that namespace
        // rewriting uses the effective namespace (e.g. the one fixed by getFixedT) rather
        // than the raw global ns array from this.options. Precedence for selector
        // ns-detection (highest first):
        //   1. `o.ns` if the caller passed it explicitly on this call
        //   2. `scopeNs` if the bound t carries it (the hook's full ns list)
        //   3. `o.ns` populated from fixedT.ns / this.options
        // This decouples selector path[0] matching from resolution scope. `o.ns`
        // continues to drive `Translator.translate` resolution unchanged.
        const selectorOpts = { ...this.options, ...o };
        if (Array.isArray(scopeNs) && !explicitCallNs) selectorOpts.ns = scopeNs;
        if (typeof o.keyPrefix === 'function') o.keyPrefix = keysFromSelector(o.keyPrefix, selectorOpts);
        const keySeparator = this.options.keySeparator || '.';
        let resultKey;
        if (o.keyPrefix && Array.isArray(key)) {
          resultKey = key.map(k => {
            if (typeof k === 'function') k = keysFromSelector(k, selectorOpts);
            return `${o.keyPrefix}${keySeparator}${k}`
          });
        } else {
          if (typeof key === 'function') key = keysFromSelector(key, selectorOpts);
          resultKey = o.keyPrefix ? `${o.keyPrefix}${keySeparator}${key}` : key;
        }
        return this.t(resultKey, o);
      };
      if (isString(lng)) {
        fixedT.lng = lng;
      } else {
        fixedT.lngs = lng;
      }
      fixedT.ns = ns;
      fixedT.keyPrefix = keyPrefix;
      return fixedT;
    }

    t(...args) {
      if (!this.translator) {
        this.logger.warn('t: called before init(); returning an empty string');
        return '';
      }
      return this.translator.translate(...args);
    }

    exists(...args) {
      return this.translator?.exists(...args);
    }

    setDefaultNamespace(ns) {
      this.options.defaultNS = ns;
      // a clone's translator has its own options object (see cloneInstance)
      if (this.translator?.options) this.translator.options.defaultNS = ns;
    }

    hasLoadedNamespace(ns, options = {}) {
      if (!this.isInitialized) {
        this.logger.warn('hasLoadedNamespace: i18next was not initialized', this.languages);
        return false;
      }
      if (!this.languages || !this.languages.length) {
        this.logger.warn('hasLoadedNamespace: i18n.languages were undefined or empty', this.languages);
        return false;
      }

      const lng = options.lng || this.resolvedLanguage || this.languages[0];
      const fallbackLng = this.options ? this.options.fallbackLng : false;
      const lastLng = this.languages[this.languages.length - 1];

      // we're in cimode so this shall pass
      if (lng.toLowerCase() === 'cimode') return true;

      const loadNotPending = (l, n) => {
        const loadState = this.services.backendConnector.state[`${l}|${n}`];
        return loadState === -1 || loadState === 0 || loadState === 2;
      };

      // optional injected check
      if (options.precheck) {
        const preResult = options.precheck(this, loadNotPending);
        if (preResult !== undefined) return preResult;
      }

      // loaded -> SUCCESS
      if (this.hasResourceBundle(lng, ns)) return true;

      // were not loading at all -> SEMI SUCCESS
      if (!this.services.backendConnector.backend || (this.options.resources && !this.options.partialBundledLanguages)) return true;

      // a passed in lng is a raw code: loadLanguages() stores it under its resolved code (formatted, reduced
      // per `load`), or skips it entirely outside supportedLngs - checking the raw code would wait forever
      const { languageUtils } = this.services;
      const loadLng = !options.lng ? lng : languageUtils.isSupportedCode(lng) && languageUtils.toResolveHierarchy(lng, false)[0];

      // failed loading ns - but at least fallback is not pending -> SEMI SUCCESS
      if ((!loadLng || loadNotPending(loadLng, ns)) && (!fallbackLng || loadNotPending(lastLng, ns))) return true;

      return false;
    }

    loadNamespaces(ns, callback) {
      const deferred = defer();

      // before init() (react-i18next's useTranslation can call it then): nothing to load yet, as in v26,
      // where the options of an instance were empty until init()
      if (!this.options.ns || !this.services.backendConnector) {
        if (callback) callback();
        return Promise.resolve();
      }
      if (isString(ns)) ns = [ns];

      ns.forEach(n => {
        if (!this.options.ns.includes(n)) this.options.ns.push(n);
      });

      this.loadResources(err => {
        deferred.resolve();
        if (callback) callback(err);
      });

      return deferred;
    }

    loadLanguages(lngs, callback) {
      const deferred = defer();

      if (isString(lngs)) lngs = [lngs];
      const preloaded = this.options.preload || [];

      const newLngs = lngs.filter(lng => !preloaded.includes(lng) && !isRefusedLanguageCode(this, lng) && this.services.languageUtils.isSupportedCode(lng));
      // Exit early if all given languages are already preloaded
      if (!newLngs.length) {
        if (callback) callback();
        return Promise.resolve();
      }

      this.options.preload = keepRecentAddedLanguages(this, preloaded.concat(newLngs));
      const done = (err) => {
        deferred.resolve();
        if (callback) callback(err);
      };
      if (this.options.resources && !this.options.partialBundledLanguages) {
        done(null);
        return deferred;
      }
      // only the added languages (with their fallbacks) are read, not all of preload again: a failed read the
      // BackendConnector no longer remembers (it keeps the most recent 1000) would be read again on every call
      const toLoad = [];
      newLngs.forEach((lng) => appendHierarchy(this, toLoad, lng));
      this.services.backendConnector.load(toLoad, this.options.ns, (err) => {
        // as in loadResources(): a language whose first read failed gets its resolved language here
        if (!err && !this.resolvedLanguage && this.language) this.setResolvedLanguage(this.language);
        done(err);
      });

      return deferred;
    }

    dir(lng) {
      if (!lng) lng = this.resolvedLanguage || (this.languages?.length > 0 ? this.languages[0] : this.language);
      if (!lng) return 'ltr';

      try {
        const l = new Intl.Locale(lng);
        if (l && l.getTextInfo) {
          const ti = l.getTextInfo();
          if (ti && ti.direction) return ti.direction
        }
      } catch (e) {/* fall through */}

      const rtlLngs = [
        'ar',
        'shu',
        'sqr',
        'ssh',
        'xaa',
        'yhd',
        'yud',
        'aao',
        'abh',
        'abv',
        'acm',
        'acq',
        'acw',
        'acx',
        'acy',
        'adf',
        'ads',
        'aeb',
        'aec',
        'afb',
        'ajp',
        'apc',
        'apd',
        'arb',
        'arq',
        'ars',
        'ary',
        'arz',
        'auz',
        'avl',
        'ayh',
        'ayl',
        'ayn',
        'ayp',
        'bbz',
        'pga',
        'he',
        'iw',
        'ps',
        'pbt',
        'pbu',
        'pst',
        'prp',
        'prd',
        'ug',
        'ur',
        'ydd',
        'yds',
        'yih',
        'ji',
        'yi',
        'hbo',
        'men',
        'xmn',
        'fa',
        'jpr',
        'peo',
        'pes',
        'prs',
        'dv',
        'sam',
        'ckb'
      ];

      const languageUtils = this.services?.languageUtils || new LanguageUtil(get()); // for uninitialized usage
      if (lng.toLowerCase().indexOf('-latn') > 1) return 'ltr';

      // the list is lowercase: with cleanCode: false the language part keeps its casing ('AR')
      return rtlLngs.includes(languageUtils.getLanguagePartFromCode(lng)?.toLowerCase()) || lng.toLowerCase().indexOf('-arab') > 1
        ? 'rtl'
        : 'ltr';
    }

    static createInstance(options = {}, callback) {
      const instance = new I18n(options, callback);
      instance.createInstance = I18n.createInstance;
      return instance;
    }

    cloneInstance(options = {}, callback = noop) {
      const forkResourceStore = options.forkResourceStore;
      if (forkResourceStore) {
        options = { ...options };
        delete options.forkResourceStore;
      }
      // preload is not inherited: the parent already loaded it into the shared store, and re-queueing it on every clone's
      // changeLanguage costs languages × namespaces per call (https://github.com/i18next/i18next/issues/2451)
      const mergedOptions = { ...this.options, preload: false, ...options, ...{ isClone: true } };
      const clone = new I18n(mergedOptions);
      // a clone logs through its parent's logger, or a copy of it with its own debug or prefix (its
      // services, translator included, keep the parent's, as before)
      clone.logger = options.debug !== undefined || options.prefix !== undefined
        ? this.logger.clone(options)
        : this.logger;
      const membersToCopy = ['store', 'language'];
      membersToCopy.forEach(m => {
        clone[m] = this[m];
      });
      clone.services = { ...this.services };
      // it sees what its parent registers, also later; what it registers itself stays its own
      clone.services.postProcessors = Object.create(this.services.postProcessors);
      clone.services.utils = {
        ...clone.services.utils,
        hasLoadedNamespace: clone.hasLoadedNamespace.bind(clone),
        reloadResources: clone.reloadResources.bind(clone)
      };
      if (forkResourceStore) {
        // faster than const clonedData = JSON.parse(JSON.stringify(this.store.data))
        const copyData = obj => {
          const copied = Array.isArray(obj) ? [...obj] : { ...obj };
          Object.keys(copied).forEach(k => {
            if (copied[k] && typeof copied[k] === 'object') copied[k] = copyData(copied[k]);
          });
          return copied;
        };
        const clonedData = copyData(this.store.data);
        clone.store = new ResourceStore(clonedData, mergedOptions, this.logger);
        clone.services.resourceStore = clone.store;
      }
      // Ensure interpolation options are always merged with defaults when cloning
      if (options.interpolation) {
        const defOpts = get();
        const mergedInterpolation = { ...defOpts.interpolation, ...this.options.interpolation, ...options.interpolation };
        const mergedForInterpolator = { ...mergedOptions, interpolation: mergedInterpolation };
        clone.services.interpolator = new Interpolator(mergedForInterpolator, this.logger);
      }
      // the codes the parent was configured with at its init(), plus those in the options given here; not the
      // languages added to the shared store since
      clone.configuredLngs = new Set([...(this.configuredLngs || []), ...configuredLanguageCodes(options)]);
      clone.translator = new Translator(clone.services, mergedOptions);
      clone.translator.on('*', (event, ...args) => {
        clone.emit(event, ...args);
      });
      clone.init(mergedOptions, callback);
      clone.translator.options = mergedOptions; // sync options
      // direct callers of the shared connector's saveMissing() (i18next-http-middleware's missing keys route)
      // keep checking the newest clone, as before; the translators pass the check of their own instance
      clone.translator.backendConnector.newestCloneHasLoadedNamespace = clone.hasLoadedNamespace.bind(clone);

      return clone;
    }

    toJSON() {
      return {
        options: this.options,
        store: this.store,
        language: this.language,
        languages: this.languages,
        resolvedLanguage: this.resolvedLanguage
      };
    }
  }

  const instance = I18n.createInstance();

  instance.createInstance;

  instance.dir;
  instance.init;
  instance.loadResources;
  instance.reloadResources;
  instance.use;
  instance.changeLanguage;
  instance.getFixedT;
  instance.t;
  instance.exists;
  instance.setDefaultNamespace;
  instance.hasLoadedNamespace;
  instance.loadNamespaces;
  instance.loadLanguages;

  /* eslint-disable
      @typescript-eslint/no-namespace,
      @typescript-eslint/no-explicit-any,
   */
  const i18n = instance;

  exports.i18n = i18n;

  Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

}));
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiZXh0ZW5zaW9uLWkxOG4uanMiLCJzb3VyY2VzIjpbImkxOG5leHQvc3JjL3V0aWxzLmpzIiwiaTE4bmV4dC9zcmMvbG9nZ2VyLmpzIiwiaTE4bmV4dC9zcmMvRXZlbnRFbWl0dGVyLmpzIiwiaTE4bmV4dC9zcmMvUmVzb3VyY2VTdG9yZS5qcyIsImkxOG5leHQvc3JjL3NlbGVjdG9yLmpzIiwiaTE4bmV4dC9zcmMvVHJhbnNsYXRvci5qcyIsImkxOG5leHQvc3JjL0xhbmd1YWdlVXRpbHMuanMiLCJpMThuZXh0L3NyYy9QbHVyYWxSZXNvbHZlci5qcyIsImkxOG5leHQvc3JjL0ludGVycG9sYXRvci5qcyIsImkxOG5leHQvc3JjL0Zvcm1hdHRlci5qcyIsImkxOG5leHQvc3JjL0JhY2tlbmRDb25uZWN0b3IuanMiLCJpMThuZXh0L3NyYy9kZWZhdWx0cy5qcyIsImkxOG5leHQvc3JjL2kxOG5leHQuanMiLCJpMThuZXh0L3NyYy9pbmRleC5qcyIsImluZGV4LnRzIl0sInNvdXJjZXNDb250ZW50IjpbImV4cG9ydCBjb25zdCBpc1N0cmluZyA9IChvYmopID0+IHR5cGVvZiBvYmogPT09ICdzdHJpbmcnO1xuXG4vLyBodHRwOi8vbGVhLnZlcm91Lm1lLzIwMTYvMTIvcmVzb2x2ZS1wcm9taXNlcy1leHRlcm5hbGx5LXdpdGgtdGhpcy1vbmUtd2VpcmQtdHJpY2svXG5leHBvcnQgY29uc3QgZGVmZXIgPSAoKSA9PiB7XG4gIGxldCByZXM7XG4gIGxldCByZWo7XG5cbiAgY29uc3QgcHJvbWlzZSA9IG5ldyBQcm9taXNlKChyZXNvbHZlLCByZWplY3QpID0+IHtcbiAgICByZXMgPSByZXNvbHZlO1xuICAgIHJlaiA9IHJlamVjdDtcbiAgfSk7XG5cbiAgcHJvbWlzZS5yZXNvbHZlID0gcmVzO1xuICBwcm9taXNlLnJlamVjdCA9IHJlajtcblxuICByZXR1cm4gcHJvbWlzZTtcbn07XG5cbmV4cG9ydCBjb25zdCBtYWtlU3RyaW5nID0gKG9iamVjdCkgPT4ge1xuICBpZiAob2JqZWN0ID09IG51bGwpIHJldHVybiAnJztcbiAgcmV0dXJuIFN0cmluZyhvYmplY3QpO1xufTtcblxuLy8gVGhlIHNoYXBlIG9mIGEgbGFuZ3VhZ2UgY29kZSB0aGF0IGkxOG5leHQgYWNjZXB0cyBmcm9tIG91dHNpZGUgKGxuZywgY2hhbmdlTGFuZ3VhZ2UsIGRldGVjdG9ycykgdW5sZXNzIGl0IGlzXG4vLyBjb25maWd1cmVkOyBvdGhlciBjb2RlcyBhcmUgcmVmdXNlZC4gTm90IGEgQkNQIDQ3IGNoZWNrOiAnZW5fVVMnLCAnemhfSGFudF9UVycsICdzckBsYXRpbicgYW5kICdkZV9ERS5VVEYtOCcgcGFzczsgbWFya3VwLCBzbGFzaGVzLCBzcGFjZXMsXG4vLyAnLi4nLCBwcm90b3R5cGUga2V5cyBhbmQgY29kZXMgb3ZlciAxMjggY2hhcmFjdGVycyBkbyBub3QuIEV4cG9ydGVkIGZvciBwbHVnaW5zIChkZXRlY3RvcnMsIGJhY2tlbmRzLCBtaWRkbGV3YXJlKS5cbmV4cG9ydCBjb25zdCBpc1NhZmVMYW5ndWFnZUNvZGUgPSAoY29kZSkgPT5cbiAgaXNTdHJpbmcoY29kZSkgJiZcbiAgL15bQS1aYS16MC05X0AuLV17MSwxMjh9JC8udGVzdChjb2RlKSAmJlxuICAhY29kZS5pbmNsdWRlcygnLi4nKSAmJlxuICAhWydfX3Byb3RvX18nLCAnY29uc3RydWN0b3InLCAncHJvdG90eXBlJ10uaW5jbHVkZXMoY29kZSk7XG5cbi8vIEEgcGx1Z2luIGRlY2xhcmVzIGl0cyBjYWxsaW5nIGNvbnZlbnRpb24gd2l0aCBgY2FsbGJhY2tBcGlgIChpbnN0YW5jZSBvciBzdGF0aWMgcHJvcGVydHkpOlxuLy8gdHJ1ZSBmb3IgY2FsbGJhY2tzLCBmYWxzZSBmb3IgcHJvbWlzZXMgKG9yIHN5bmMgdmFsdWVzKSwgdW5kZWZpbmVkIHRvIGhhdmUgaXQgZ3Vlc3NlZCBmcm9tIEZ1bmN0aW9uLmxlbmd0aFxuZXhwb3J0IGNvbnN0IGNhbGxiYWNrQXBpT2YgPSAocGx1Z2luKSA9PiBwbHVnaW4/LmNhbGxiYWNrQXBpID8/IHBsdWdpbj8uY29uc3RydWN0b3I/LmNhbGxiYWNrQXBpO1xuXG5leHBvcnQgY29uc3QgY29weSA9IChhLCBzLCB0KSA9PiB7XG4gIGEuZm9yRWFjaCgobSkgPT4ge1xuICAgIGlmIChzW21dKSB0W21dID0gc1ttXTtcbiAgfSk7XG59O1xuXG4vLyBXZSBleHRyYWN0IG91dCB0aGUgUmVnRXhwIGRlZmluaXRpb24gdG8gaW1wcm92ZSBwZXJmb3JtYW5jZSB3aXRoIFJlYWN0IE5hdGl2ZSBBbmRyb2lkLCB3aGljaCBoYXMgcG9vciBSZWdFeHBcbi8vIGluaXRpYWxpemF0aW9uIHBlcmZvcm1hbmNlXG5jb25zdCBsYXN0T2ZQYXRoU2VwYXJhdG9yUmVnRXhwID0gLyMjIy9nO1xuXG5jb25zdCBjbGVhbktleSA9IChrZXkpID0+XG4gIGtleSAmJiBrZXkuaW5jbHVkZXMoJyMjIycpID8ga2V5LnJlcGxhY2UobGFzdE9mUGF0aFNlcGFyYXRvclJlZ0V4cCwgJy4nKSA6IGtleTtcblxuLy8gb25seSBvYmplY3RzIChhbmQgZnVuY3Rpb25zKSBob2xkIGtleXM6IGEgc3RyaW5nLCBudW1iZXIgb3IgYm9vbGVhbiBiZWxvdyBhIGtleSBlbmRzIHRoZSBwYXRoLFxuLy8gc28gc2V0UGF0aCBrZWVwcyB0aGUgcmVzdCBmbGF0IGluc3RlYWQgb2YgdGhyb3dpbmcgb24gdGhlIHByaW1pdGl2ZVxuY29uc3QgY2FuTm90VHJhdmVyc2VEZWVwZXIgPSAob2JqZWN0KSA9PlxuICAhb2JqZWN0IHx8ICh0eXBlb2Ygb2JqZWN0ICE9PSAnb2JqZWN0JyAmJiB0eXBlb2Ygb2JqZWN0ICE9PSAnZnVuY3Rpb24nKTtcblxuY29uc3QgZ2V0TGFzdE9mUGF0aCA9IChvYmplY3QsIHBhdGgsIEVtcHR5KSA9PiB7XG4gIGNvbnN0IHN0YWNrID0gIWlzU3RyaW5nKHBhdGgpID8gcGF0aCA6IHBhdGguc3BsaXQoJy4nKTtcbiAgbGV0IHN0YWNrSW5kZXggPSAwO1xuICAvLyBpdGVyYXRlIHRocm91Z2ggdGhlIHN0YWNrLCBidXQgbGVhdmUgdGhlIGxhc3QgaXRlbVxuICB3aGlsZSAoc3RhY2tJbmRleCA8IHN0YWNrLmxlbmd0aCAtIDEpIHtcbiAgICBpZiAoY2FuTm90VHJhdmVyc2VEZWVwZXIob2JqZWN0KSkgcmV0dXJuIHt9O1xuXG4gICAgY29uc3Qga2V5ID0gY2xlYW5LZXkoc3RhY2tbc3RhY2tJbmRleF0pO1xuICAgIGlmICghb2JqZWN0W2tleV0gJiYgRW1wdHkpIG9iamVjdFtrZXldID0gbmV3IEVtcHR5KCk7XG4gICAgLy8gcHJldmVudCBwcm90b3R5cGUgcG9sbHV0aW9uXG4gICAgaWYgKE9iamVjdC5wcm90b3R5cGUuaGFzT3duUHJvcGVydHkuY2FsbChvYmplY3QsIGtleSkpIHtcbiAgICAgIG9iamVjdCA9IG9iamVjdFtrZXldO1xuICAgIH0gZWxzZSB7XG4gICAgICBvYmplY3QgPSB7fTtcbiAgICB9XG4gICAgKytzdGFja0luZGV4O1xuICB9XG5cbiAgaWYgKGNhbk5vdFRyYXZlcnNlRGVlcGVyKG9iamVjdCkpIHJldHVybiB7fTtcbiAgcmV0dXJuIHtcbiAgICBvYmo6IG9iamVjdCxcbiAgICBrOiBjbGVhbktleShzdGFja1tzdGFja0luZGV4XSksXG4gIH07XG59O1xuXG5leHBvcnQgY29uc3Qgc2V0UGF0aCA9IChvYmplY3QsIHBhdGgsIG5ld1ZhbHVlKSA9PiB7XG4gIGNvbnN0IHsgb2JqLCBrIH0gPSBnZXRMYXN0T2ZQYXRoKG9iamVjdCwgcGF0aCwgT2JqZWN0KTtcbiAgLy8gYW4gYXJyYXkncyBsZW5ndGggdGFrZXMgbm8gdmFsdWUgKGBJbnZhbGlkIGFycmF5IGxlbmd0aGApOiBzdWNoIGEga2V5IHN0YXlzIGZsYXQgdG9vXG4gIGlmICgob2JqICE9PSB1bmRlZmluZWQgJiYgIShBcnJheS5pc0FycmF5KG9iaikgJiYgayA9PT0gJ2xlbmd0aCcpKSB8fCBwYXRoLmxlbmd0aCA9PT0gMSkge1xuICAgIG9ialtrXSA9IG5ld1ZhbHVlO1xuICAgIHJldHVybjtcbiAgfVxuXG4gIGxldCBlID0gcGF0aFtwYXRoLmxlbmd0aCAtIDFdO1xuICBsZXQgcCA9IHBhdGguc2xpY2UoMCwgcGF0aC5sZW5ndGggLSAxKTtcbiAgbGV0IGxhc3QgPSBnZXRMYXN0T2ZQYXRoKG9iamVjdCwgcCwgT2JqZWN0KTtcbiAgd2hpbGUgKGxhc3Qub2JqID09PSB1bmRlZmluZWQgJiYgcC5sZW5ndGgpIHtcbiAgICBlID0gYCR7cFtwLmxlbmd0aCAtIDFdfS4ke2V9YDtcbiAgICBwID0gcC5zbGljZSgwLCBwLmxlbmd0aCAtIDEpO1xuICAgIGxhc3QgPSBnZXRMYXN0T2ZQYXRoKG9iamVjdCwgcCwgT2JqZWN0KTtcbiAgICBpZiAobGFzdD8ub2JqICYmIHR5cGVvZiBsYXN0Lm9ialtgJHtsYXN0Lmt9LiR7ZX1gXSAhPT0gJ3VuZGVmaW5lZCcpIHtcbiAgICAgIGxhc3Qub2JqID0gdW5kZWZpbmVkO1xuICAgIH1cbiAgfVxuICBsYXN0Lm9ialtgJHtsYXN0Lmt9LiR7ZX1gXSA9IG5ld1ZhbHVlO1xufTtcblxuZXhwb3J0IGNvbnN0IHB1c2hQYXRoID0gKG9iamVjdCwgcGF0aCwgbmV3VmFsdWUsIGNvbmNhdCkgPT4ge1xuICBjb25zdCB7IG9iaiwgayB9ID0gZ2V0TGFzdE9mUGF0aChvYmplY3QsIHBhdGgsIE9iamVjdCk7XG5cbiAgLy8gb3duIGtleXMgb25seTogYSBsYW5ndWFnZSBjb2RlIGZyb20gYSByZXF1ZXN0IGNhbiBuYW1lIGFuIGluaGVyaXRlZCBwcm9wZXJ0eSAoYGhhc093blByb3BlcnR5YClcbiAgaWYgKCFPYmplY3QucHJvdG90eXBlLmhhc093blByb3BlcnR5LmNhbGwob2JqLCBrKSB8fCAhb2JqW2tdKSBvYmpba10gPSBbXTtcbiAgaWYgKGNvbmNhdCkgb2JqW2tdID0gb2JqW2tdLmNvbmNhdChuZXdWYWx1ZSk7XG4gIGlmICghY29uY2F0KSBvYmpba10ucHVzaChuZXdWYWx1ZSk7XG59O1xuXG5leHBvcnQgY29uc3QgZ2V0UGF0aCA9IChvYmplY3QsIHBhdGgpID0+IHtcbiAgY29uc3QgeyBvYmosIGsgfSA9IGdldExhc3RPZlBhdGgob2JqZWN0LCBwYXRoKTtcblxuICBpZiAoIW9iaikgcmV0dXJuIHVuZGVmaW5lZDtcbiAgaWYgKCFPYmplY3QucHJvdG90eXBlLmhhc093blByb3BlcnR5LmNhbGwob2JqLCBrKSkgcmV0dXJuIHVuZGVmaW5lZDtcbiAgcmV0dXJuIG9ialtrXTtcbn07XG5cbmV4cG9ydCBjb25zdCBnZXRQYXRoV2l0aERlZmF1bHRzID0gKGRhdGEsIGRlZmF1bHREYXRhLCBrZXkpID0+IHtcbiAgY29uc3QgdmFsdWUgPSBnZXRQYXRoKGRhdGEsIGtleSk7XG4gIGlmICh2YWx1ZSAhPT0gdW5kZWZpbmVkKSB7XG4gICAgcmV0dXJuIHZhbHVlO1xuICB9XG4gIC8vIEZhbGxiYWNrIHRvIGRlZmF1bHQgdmFsdWVzXG4gIHJldHVybiBnZXRQYXRoKGRlZmF1bHREYXRhLCBrZXkpO1xufTtcblxuY29uc3QgaXNMZWFmID0gKHZhbHVlKSA9PiB2YWx1ZSA9PT0gbnVsbCB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnIHx8IHZhbHVlIGluc3RhbmNlb2YgU3RyaW5nO1xuXG5leHBvcnQgY29uc3QgZGVlcEV4dGVuZCA9ICh0YXJnZXQsIHNvdXJjZSwgb3ZlcndyaXRlKSA9PiB7XG4gIGZvciAoY29uc3QgcHJvcCBpbiBzb3VyY2UpIHtcbiAgICBpZiAocHJvcCAhPT0gJ19fcHJvdG9fXycgJiYgcHJvcCAhPT0gJ2NvbnN0cnVjdG9yJykge1xuICAgICAgaWYgKE9iamVjdC5wcm90b3R5cGUuaGFzT3duUHJvcGVydHkuY2FsbCh0YXJnZXQsIHByb3ApKSB7XG4gICAgICAgIC8vIElmIHdlIHJlYWNoZWQgYSBsZWFmIChzdHJpbmcsIG51bWJlciwgYm9vbGVhbiBvciBudWxsKSBpbiB0YXJnZXQgb3Igc291cmNlIHRoZW4gcmVwbGFjZSB3aXRoIHNvdXJjZSBvciBza2lwIGRlcGVuZGluZyBvbiB0aGUgJ292ZXJ3cml0ZScgc3dpdGNoXG4gICAgICAgIGlmIChpc0xlYWYodGFyZ2V0W3Byb3BdKSB8fCBpc0xlYWYoc291cmNlW3Byb3BdKSkge1xuICAgICAgICAgIGlmIChvdmVyd3JpdGUpIHRhcmdldFtwcm9wXSA9IHNvdXJjZVtwcm9wXTtcbiAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICBkZWVwRXh0ZW5kKHRhcmdldFtwcm9wXSwgc291cmNlW3Byb3BdLCBvdmVyd3JpdGUpO1xuICAgICAgICB9XG4gICAgICB9IGVsc2Uge1xuICAgICAgICB0YXJnZXRbcHJvcF0gPSBzb3VyY2VbcHJvcF07XG4gICAgICB9XG4gICAgfVxuICB9XG4gIHJldHVybiB0YXJnZXQ7XG59O1xuXG5leHBvcnQgY29uc3QgcmVnZXhFc2NhcGUgPSAoc3RyKSA9PlxuICAvKiBlc2xpbnQgbm8tdXNlbGVzcy1lc2NhcGU6IDAgKi9cbiAgc3RyLnJlcGxhY2UoL1tcXC1cXFtcXF1cXC9cXHtcXH1cXChcXClcXCpcXCtcXD9cXC5cXFxcXFxeXFwkXFx8XS9nLCAnXFxcXCQmJyk7XG5cbmNvbnN0IF9lbnRpdHlNYXAgPSB7XG4gICcmJzogJyZhbXA7JyxcbiAgJzwnOiAnJmx0OycsXG4gICc+JzogJyZndDsnLFxuICAnXCInOiAnJnF1b3Q7JyxcbiAgXCInXCI6ICcmIzM5OycsXG59O1xuXG5leHBvcnQgY29uc3QgZXNjYXBlID0gKGRhdGEpID0+IHtcbiAgaWYgKGlzU3RyaW5nKGRhdGEpKSB7XG4gICAgcmV0dXJuIGRhdGEucmVwbGFjZSgvWyY8PlwiJ10vZywgKHMpID0+IF9lbnRpdHlNYXBbc10pO1xuICB9XG5cbiAgcmV0dXJuIGRhdGE7XG59O1xuXG4vKipcbiAqIFRoaXMgaXMgYSByZXVzYWJsZSByZWd1bGFyIGV4cHJlc3Npb24gY2FjaGUgY2xhc3MuIEdpdmVuIGEgY2VydGFpbiBtYXhpbXVtIG51bWJlciBvZiByZWd1bGFyIGV4cHJlc3Npb25zIHdlJ3JlXG4gKiBhbGxvd2VkIHRvIHN0b3JlIGluIHRoZSBjYWNoZSwgaXQgcHJvdmlkZXMgYSB3YXkgdG8gYXZvaWQgcmVjcmVhdGluZyByZWd1bGFyIGV4cHJlc3Npb24gb2JqZWN0cyBvdmVyIGFuZCBvdmVyLlxuICogV2hlbiBpdCBuZWVkcyB0byBldmljdCBzb21ldGhpbmcsIGl0IGV2aWN0cyB0aGUgb2xkZXN0IG9uZS5cbiAqL1xuY2xhc3MgUmVnRXhwQ2FjaGUge1xuICBjb25zdHJ1Y3RvcihjYXBhY2l0eSkge1xuICAgIHRoaXMuY2FwYWNpdHkgPSBjYXBhY2l0eTtcbiAgICB0aGlzLnJlZ0V4cE1hcCA9IG5ldyBNYXAoKTtcbiAgICAvLyBTaW5jZSBvdXIgY2FwYWNpdHkgdGVuZHMgdG8gYmUgZmFpcmx5IHNtYWxsLCBgLnNoaWZ0KClgIHdpbGwgYmUgZmFpcmx5IHF1aWNrIGRlc3BpdGUgYmVpbmcgTyhuKS4gV2UganVzdCB1c2UgYVxuICAgIC8vIG5vcm1hbCBhcnJheSB0byBrZWVwIGl0IHNpbXBsZS5cbiAgICB0aGlzLnJlZ0V4cFF1ZXVlID0gW107XG4gIH1cblxuICBnZXRSZWdFeHAocGF0dGVybikge1xuICAgIGNvbnN0IHJlZ0V4cEZyb21DYWNoZSA9IHRoaXMucmVnRXhwTWFwLmdldChwYXR0ZXJuKTtcbiAgICBpZiAocmVnRXhwRnJvbUNhY2hlICE9PSB1bmRlZmluZWQpIHtcbiAgICAgIHJldHVybiByZWdFeHBGcm9tQ2FjaGU7XG4gICAgfVxuICAgIGNvbnN0IHJlZ0V4cE5ldyA9IG5ldyBSZWdFeHAocGF0dGVybik7XG4gICAgaWYgKHRoaXMucmVnRXhwUXVldWUubGVuZ3RoID09PSB0aGlzLmNhcGFjaXR5KSB7XG4gICAgICB0aGlzLnJlZ0V4cE1hcC5kZWxldGUodGhpcy5yZWdFeHBRdWV1ZS5zaGlmdCgpKTtcbiAgICB9XG4gICAgdGhpcy5yZWdFeHBNYXAuc2V0KHBhdHRlcm4sIHJlZ0V4cE5ldyk7XG4gICAgdGhpcy5yZWdFeHBRdWV1ZS5wdXNoKHBhdHRlcm4pO1xuICAgIHJldHVybiByZWdFeHBOZXc7XG4gIH1cbn1cblxuY29uc3QgY2hhcnMgPSBbJyAnLCAnLCcsICc/JywgJyEnLCAnOyddO1xuLy8gV2UgY2FjaGUgUmVnRXhwcyB0byBpbXByb3ZlIHBlcmZvcm1hbmNlIHdpdGggUmVhY3QgTmF0aXZlIEFuZHJvaWQsIHdoaWNoIGhhcyBwb29yIFJlZ0V4cCBpbml0aWFsaXphdGlvbiBwZXJmb3JtYW5jZS5cbi8vIENhcGFjaXR5IG9mIDIwIHNob3VsZCBiZSBwbGVudHksIGFzIG5zU2VwYXJhdG9yL2tleVNlcGFyYXRvciBkb24ndCB0ZW5kIHRvIHZhcnkgbXVjaCBhY3Jvc3MgY2FsbHMuXG5jb25zdCBsb29rc0xpa2VPYmplY3RQYXRoUmVnRXhwQ2FjaGUgPSBuZXcgUmVnRXhwQ2FjaGUoMjApO1xuXG5leHBvcnQgY29uc3QgbG9va3NMaWtlT2JqZWN0UGF0aCA9IChrZXksIG5zU2VwYXJhdG9yLCBrZXlTZXBhcmF0b3IpID0+IHtcbiAgbnNTZXBhcmF0b3IgPSBuc1NlcGFyYXRvciB8fCAnJztcbiAga2V5U2VwYXJhdG9yID0ga2V5U2VwYXJhdG9yIHx8ICcnO1xuICBjb25zdCBwb3NzaWJsZUNoYXJzID0gY2hhcnMuZmlsdGVyKChjKSA9PiAhbnNTZXBhcmF0b3IuaW5jbHVkZXMoYykgJiYgIWtleVNlcGFyYXRvci5pbmNsdWRlcyhjKSk7XG4gIGlmIChwb3NzaWJsZUNoYXJzLmxlbmd0aCA9PT0gMCkgcmV0dXJuIHRydWU7XG4gIGNvbnN0IHIgPSBsb29rc0xpa2VPYmplY3RQYXRoUmVnRXhwQ2FjaGUuZ2V0UmVnRXhwKFxuICAgIGAoJHtwb3NzaWJsZUNoYXJzLm1hcCgoYykgPT4gKGMgPT09ICc/JyA/ICdcXFxcPycgOiBjKSkuam9pbignfCcpfSlgLFxuICApO1xuICBsZXQgbWF0Y2hlZCA9ICFyLnRlc3Qoa2V5KTtcbiAgaWYgKCFtYXRjaGVkKSB7XG4gICAgY29uc3Qga2kgPSBrZXkuaW5kZXhPZihrZXlTZXBhcmF0b3IpO1xuICAgIGlmIChraSA+IDAgJiYgIXIudGVzdChrZXkuc3Vic3RyaW5nKDAsIGtpKSkpIHtcbiAgICAgIG1hdGNoZWQgPSB0cnVlO1xuICAgIH1cbiAgfVxuICByZXR1cm4gbWF0Y2hlZDtcbn07XG5cbi8vIGRlZXBGaW5kIGpvaW5zIHVwIHRvIHRoaXMgbWFueSBzZWdtZW50cyBvZiBhIGtleSBpbnRvIGZsYXQga2V5cyAoc2VlIGJlbG93KVxuY29uc3QgTUFYX0pPSU5FRF9TRUdNRU5UUyA9IDEwMDtcblxuLyoqXG4gKiBHaXZlblxuICpcbiAqIDEuIGEgdG9wIGxldmVsIG9iamVjdCBvYmosIGFuZFxuICogMi4gYSBwYXRoIHRvIGEgZGVlcGx5IG5lc3RlZCBzdHJpbmcgb3Igb2JqZWN0IHdpdGhpbiBpdFxuICpcbiAqIEZpbmQgYW5kIHJldHVybiB0aGF0IGRlZXBseSBuZXN0ZWQgc3RyaW5nIG9yIG9iamVjdC4gVGhlIGNhdmVhdCBpcyB0aGF0IHRoZSBrZXlzIG9mIG9iamVjdHMgd2l0aGluIHRoZSBuZXN0aW5nIGNoYWluXG4gKiBtYXkgY29udGFpbiBwZXJpb2QgY2hhcmFjdGVycy4gVGhlcmVmb3JlLCB3ZSBuZWVkIHRvIERGUyBhbmQgZXhwbG9yZSBhbGwgcG9zc2libGUga2V5cyBhdCBlYWNoIHN0ZXAgdW50aWwgd2UgZmluZCB0aGVcbiAqIGRlZXBseSBuZXN0ZWQgc3RyaW5nIG9yIG9iamVjdC5cbiAqL1xuZXhwb3J0IGNvbnN0IGRlZXBGaW5kID0gKG9iaiwgcGF0aCwga2V5U2VwYXJhdG9yID0gJy4nKSA9PiB7XG4gIGlmICghb2JqKSByZXR1cm4gdW5kZWZpbmVkO1xuICBpZiAob2JqW3BhdGhdKSB7XG4gICAgaWYgKCFPYmplY3QucHJvdG90eXBlLmhhc093blByb3BlcnR5LmNhbGwob2JqLCBwYXRoKSkgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICByZXR1cm4gb2JqW3BhdGhdO1xuICB9XG4gIC8vIGtleVNlcGFyYXRvcjogZmFsc2UgbWVhbnMgZmxhdCBrZXlzIG9ubHksIHRoZXJlIGlzIG5vdGhpbmcgdG8gc3BsaXQgKG5vdCBldmVuIGF0IHRoZSB0ZXh0ICdmYWxzZScpXG4gIGlmICgha2V5U2VwYXJhdG9yKSB7XG4gICAgcmV0dXJuIE9iamVjdC5wcm90b3R5cGUuaGFzT3duUHJvcGVydHkuY2FsbChvYmosIHBhdGgpID8gb2JqW3BhdGhdIDogdW5kZWZpbmVkO1xuICB9XG4gIGNvbnN0IHRva2VucyA9IHBhdGguc3BsaXQoa2V5U2VwYXJhdG9yKTtcbiAgLy8gSm9pbmluZyBzZWdtZW50cyBpbnRvIGZsYXQga2V5cyBjb3N0cyBzZWdtZW50cyB4IGxlbmd0aDogYSBrZXkgZnJvbSBhIHJlcXVlc3Qgd2l0aCAxMDAsMDAwXG4gIC8vIHNlZ21lbnRzIGhlbGQgdCgpIGZvciBzZWNvbmRzLiBCZXlvbmQgdGhpcywgb25seSB0aGUgd2hvbGUgZmxhdCBrZXkgKGFsc28gd2l0aCBhbiBlbXB0eSBvciAwXG4gIC8vIHZhbHVlLCB3aGljaCB0aGUgY2hlY2sgYWJvdmUgc2tpcHMpIGFuZCB0aGUgbmVzdGVkIHBhdGggY291bnQuXG4gIGlmICh0b2tlbnMubGVuZ3RoID4gTUFYX0pPSU5FRF9TRUdNRU5UUykge1xuICAgIHJldHVybiBPYmplY3QucHJvdG90eXBlLmhhc093blByb3BlcnR5LmNhbGwob2JqLCBwYXRoKSA/IG9ialtwYXRoXSA6IHVuZGVmaW5lZDtcbiAgfVxuICBsZXQgY3VycmVudCA9IG9iajtcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCB0b2tlbnMubGVuZ3RoOykge1xuICAgIGlmICghY3VycmVudCB8fCB0eXBlb2YgY3VycmVudCAhPT0gJ29iamVjdCcpIHtcbiAgICAgIHJldHVybiB1bmRlZmluZWQ7XG4gICAgfVxuICAgIGxldCBuZXh0O1xuICAgIGxldCBuZXh0UGF0aCA9ICcnO1xuICAgIGZvciAobGV0IGogPSBpOyBqIDwgdG9rZW5zLmxlbmd0aDsgKytqKSB7XG4gICAgICBpZiAoaiAhPT0gaSkge1xuICAgICAgICBuZXh0UGF0aCArPSBrZXlTZXBhcmF0b3I7XG4gICAgICB9XG4gICAgICBuZXh0UGF0aCArPSB0b2tlbnNbal07XG4gICAgICBuZXh0ID0gY3VycmVudFtuZXh0UGF0aF07XG4gICAgICAvLyBsaWtlIHRoZSB0b3AtbGV2ZWwgbG9va3VwIGFib3ZlLCBkb24ndCByZXNvbHZlIHRvIGJ1aWx0LWluIG1ldGhvZHMgc3VjaCBhc1xuICAgICAgLy8gYGNvbnN0cnVjdG9yYCBvciBgdG9TdHJpbmdgLCB3aGljaCB3b3VsZCBiZSBwcmludGVkIGFzIGZ1bmN0aW9uIHNvdXJjZSxcbiAgICAgIC8vIGFuZCBkb24ndCB3YWxrIGludG8gdGhlIHByb3RvdHlwZSB2aWEgYF9fcHJvdG9fX2BcbiAgICAgIGlmIChcbiAgICAgICAgKHR5cGVvZiBuZXh0ID09PSAnZnVuY3Rpb24nIHx8IG5leHRQYXRoID09PSAnX19wcm90b19fJykgJiZcbiAgICAgICAgIU9iamVjdC5wcm90b3R5cGUuaGFzT3duUHJvcGVydHkuY2FsbChjdXJyZW50LCBuZXh0UGF0aClcbiAgICAgICkge1xuICAgICAgICBuZXh0ID0gdW5kZWZpbmVkO1xuICAgICAgfVxuICAgICAgaWYgKG5leHQgIT09IHVuZGVmaW5lZCkge1xuICAgICAgICBpZiAoWydzdHJpbmcnLCAnbnVtYmVyJywgJ2Jvb2xlYW4nXS5pbmNsdWRlcyh0eXBlb2YgbmV4dCkgJiYgaiA8IHRva2Vucy5sZW5ndGggLSAxKSB7XG4gICAgICAgICAgY29udGludWU7XG4gICAgICAgIH1cbiAgICAgICAgaSArPSBqIC0gaSArIDE7XG4gICAgICAgIGJyZWFrO1xuICAgICAgfVxuICAgIH1cbiAgICBjdXJyZW50ID0gbmV4dDtcbiAgfVxuICByZXR1cm4gY3VycmVudDtcbn07XG5cbmV4cG9ydCBjb25zdCBnZXRDbGVhbmVkQ29kZSA9IChjb2RlKSA9PiBjb2RlPy5yZXBsYWNlKC9fL2csICctJyk7XG5cbmNvbnN0IGlzU3BhY2UgPSAoYykgPT4gYyA9PT0gJyAnIHx8IGMgPT09ICdcXHQnIHx8IGMgPT09ICdcXG4nIHx8IGMgPT09ICdcXHInO1xuXG4vLyBUaGUgcGFyZW50aGVzZXMgb2YgYSBmb3JtYXQncyBvcHRpb25zLCB3aXRob3V0IHRob3NlIGluIGEgcXVvdGVkIG9wdGlvbiB2YWx1ZTogYSBxdW90ZSBvcGVucyBhIHZhbHVlIHJpZ2h0XG4vLyBhZnRlciBgKGAsIGA6YCBvciBgO2AgYW5kIGNsb3NlcyBiZWZvcmUgYClgIG9yIGA7YCwgc28gYHRleHQ6ICcoJ2AgaXMgb25lIHZhbHVlIGFuZCB0aGUgYXBvc3Ryb3BoZSBvZlxuLy8gYHRleHQ6IGRvbid0YCBpcyBubyBxdW90ZS5cbmNvbnN0IGhhc1VuY2xvc2VkUGFyZW4gPSAoc3RyKSA9PiB7XG4gIGxldCBkZXB0aCA9IDA7XG4gIGxldCBxdW90ZWQgPSBmYWxzZTtcbiAgbGV0IHByZXYgPSAnJzsgLy8gdGhlIGxhc3QgY2hhcmFjdGVyIGJlZm9yZSBpIHRoYXQgaXMgbm90IGEgc3BhY2UsIG91dHNpZGUgYSBxdW90ZWQgdmFsdWVcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBzdHIubGVuZ3RoOyBpICs9IDEpIHtcbiAgICBjb25zdCBjID0gc3RyW2ldO1xuICAgIGlmIChxdW90ZWQpIHtcbiAgICAgIGlmIChjID09PSBcIidcIikge1xuICAgICAgICBsZXQgaiA9IGkgKyAxO1xuICAgICAgICB3aGlsZSAoaiA8IHN0ci5sZW5ndGggJiYgaXNTcGFjZShzdHJbal0pKSBqICs9IDE7XG4gICAgICAgIGlmIChzdHJbal0gPT09ICcpJyB8fCBzdHJbal0gPT09ICc7Jykge1xuICAgICAgICAgIHF1b3RlZCA9IGZhbHNlO1xuICAgICAgICAgIHByZXYgPSBjO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfSBlbHNlIGlmIChjID09PSBcIidcIiAmJiAocHJldiA9PT0gJygnIHx8IHByZXYgPT09ICc6JyB8fCBwcmV2ID09PSAnOycpKSB7XG4gICAgICBxdW90ZWQgPSB0cnVlO1xuICAgIH0gZWxzZSB7XG4gICAgICBpZiAoYyA9PT0gJygnKSBkZXB0aCArPSAxO1xuICAgICAgZWxzZSBpZiAoYyA9PT0gJyknICYmIGRlcHRoID4gMCkgZGVwdGggLT0gMTtcbiAgICAgIGlmICghaXNTcGFjZShjKSkgcHJldiA9IGM7XG4gICAgfVxuICB9XG4gIHJldHVybiBkZXB0aCA+IDA7XG59O1xuXG4vLyBGb3JtYXRzIHNwbGl0IGF0IHRoZSBmb3JtYXQgc2VwYXJhdG9yLCBrZWVwaW5nIGEgc2VwYXJhdG9yIGluc2lkZSB0aGUgcGFyZW50aGVzZXMgb2YgYSBmb3JtYXQncyBvcHRpb25zOlxuLy8gYGpvaW4oc2VwYXJhdG9yOiAnLCAnKSwgdXBwZXJjYXNlYCBnaXZlcyBgam9pbihzZXBhcmF0b3I6ICcsICcpYCBhbmQgYCB1cHBlcmNhc2VgLlxuZXhwb3J0IGNvbnN0IHNwbGl0Rm9ybWF0cyA9IChzdHIsIHNlcGFyYXRvcikgPT4ge1xuICBjb25zdCByYXcgPSBzdHIuc3BsaXQoc2VwYXJhdG9yKTtcbiAgY29uc3QgZm9ybWF0cyA9IFtdO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IHJhdy5sZW5ndGg7IGkgKz0gMSkge1xuICAgIGxldCBmID0gcmF3W2ldO1xuICAgIHdoaWxlIChoYXNVbmNsb3NlZFBhcmVuKGYpICYmIGkgKyAxIDwgcmF3Lmxlbmd0aCkge1xuICAgICAgaSArPSAxO1xuICAgICAgZiA9IGAke2Z9JHtzZXBhcmF0b3J9JHtyYXdbaV19YDtcbiAgICB9XG4gICAgZm9ybWF0cy5wdXNoKGYpO1xuICB9XG4gIHJldHVybiBmb3JtYXRzO1xufTtcbiIsImltcG9ydCB7IGlzU3RyaW5nIH0gZnJvbSAnLi91dGlscy5qcyc7XG5cbmNvbnN0IGNvbnNvbGVMb2dnZXIgPSB7XG4gIHR5cGU6ICdsb2dnZXInLFxuXG4gIGxvZyhhcmdzKSB7XG4gICAgdGhpcy5vdXRwdXQoJ2xvZycsIGFyZ3MpO1xuICB9LFxuXG4gIHdhcm4oYXJncykge1xuICAgIHRoaXMub3V0cHV0KCd3YXJuJywgYXJncyk7XG4gIH0sXG5cbiAgZXJyb3IoYXJncykge1xuICAgIHRoaXMub3V0cHV0KCdlcnJvcicsIGFyZ3MpO1xuICB9LFxuXG4gIG91dHB1dCh0eXBlLCBhcmdzKSB7XG4gICAgLyogZXNsaW50IG5vLWNvbnNvbGU6IDAgKi9cbiAgICBjb25zb2xlPy5bdHlwZV0/LmFwcGx5Py4oY29uc29sZSwgYXJncyk7XG4gIH0sXG59O1xuXG4vLyBFYWNoIGkxOG5leHQgaW5zdGFuY2UgaGFzIGl0cyBvd24gTG9nZ2VyIChjbG9uZXMgc2hhcmUgdGhlaXIgcGFyZW50J3MpOyB0aGUgZGVmYXVsdCBleHBvcnQgc2VydmVzXG4vLyB0aGUgY2xhc3NlcyB3aGVuIHRoZXkgYXJlIHVzZWQgd2l0aG91dCBhbiBpbnN0YW5jZS5cbmV4cG9ydCBjbGFzcyBMb2dnZXIge1xuICBjb25zdHJ1Y3Rvcihjb25jcmV0ZUxvZ2dlciwgb3B0aW9ucyA9IHt9KSB7XG4gICAgdGhpcy5pbml0KGNvbmNyZXRlTG9nZ2VyLCBvcHRpb25zKTtcbiAgfVxuXG4gIGluaXQoY29uY3JldGVMb2dnZXIsIG9wdGlvbnMgPSB7fSkge1xuICAgIHRoaXMucHJlZml4ID0gb3B0aW9ucy5wcmVmaXggfHwgJ2kxOG5leHQ6JztcbiAgICB0aGlzLmxvZ2dlciA9IGNvbmNyZXRlTG9nZ2VyIHx8IGNvbnNvbGVMb2dnZXI7XG4gICAgdGhpcy5vcHRpb25zID0gb3B0aW9ucztcbiAgICB0aGlzLmRlYnVnID0gb3B0aW9ucy5kZWJ1ZztcbiAgICB0aGlzLnNlZW4gPSBuZXcgU2V0KCk7XG4gIH1cblxuICBsb2coLi4uYXJncykge1xuICAgIHJldHVybiB0aGlzLmZvcndhcmQoYXJncywgJ2xvZycsICcnLCB0cnVlKTtcbiAgfVxuXG4gIHdhcm4oLi4uYXJncykge1xuICAgIHJldHVybiB0aGlzLmZvcndhcmQoYXJncywgJ3dhcm4nLCAnJywgdHJ1ZSk7XG4gIH1cblxuICBlcnJvciguLi5hcmdzKSB7XG4gICAgcmV0dXJuIHRoaXMuZm9yd2FyZChhcmdzLCAnZXJyb3InLCAnJyk7XG4gIH1cblxuICBkZXByZWNhdGUoLi4uYXJncykge1xuICAgIHJldHVybiB0aGlzLmZvcndhcmQoYXJncywgJ3dhcm4nLCAnV0FSTklORyBERVBSRUNBVEVEOiAnLCB0cnVlKTtcbiAgfVxuXG4gIC8vIEEgZGVidWcgbWVzc2FnZSBsb2dnZWQgb25jZSBwZXIga2V5LiBwb255dGFpbDogcmVtZW1iZXJzIDEwMDAga2V5cyBwZXIgbG9nZ2VyLCB0aGVuIHN0YXlzIHF1aWV0XG4gIG9uY2Uoa2V5LCBsdmwsIC4uLmFyZ3MpIHtcbiAgICBpZiAoIXRoaXMuZGVidWcgfHwgdGhpcy5zZWVuLmhhcyhrZXkpIHx8IHRoaXMuc2Vlbi5zaXplID49IDEwMDApIHJldHVybiBudWxsO1xuICAgIHRoaXMuc2Vlbi5hZGQoa2V5KTtcbiAgICByZXR1cm4gdGhpc1tsdmxdKC4uLmFyZ3MpO1xuICB9XG5cbiAgZm9yd2FyZChhcmdzLCBsdmwsIHByZWZpeCwgZGVidWdPbmx5KSB7XG4gICAgaWYgKGRlYnVnT25seSAmJiAhdGhpcy5kZWJ1ZykgcmV0dXJuIG51bGw7XG4gICAgLy8gU3RyaXAgY29udHJvbCBjaGFyYWN0ZXJzIGZyb20gc3RyaW5nIGFyZ3MgdG8gcHJldmVudCBsb2cgZm9yZ2luZyB2aWFcbiAgICAvLyB1c2VyLWNvbnRyb2xsZWQgdHJhbnNsYXRpb24ga2V5cywgbGFuZ3VhZ2VzLCBuYW1lc3BhY2VzLCBvciBpbnRlcnBvbGF0aW9uXG4gICAgLy8gdmFyaWFibGUgbmFtZXMgKENXRS0xMTcpLlxuICAgIC8vIGVzbGludC1kaXNhYmxlLW5leHQtbGluZSBuby1jb250cm9sLXJlZ2V4XG4gICAgYXJncyA9IGFyZ3MubWFwKChhKSA9PiAoaXNTdHJpbmcoYSkgPyBhLnJlcGxhY2UoL1tcXHJcXG5cXHgwMC1cXHgxRlxceDdGXS9nLCAnICcpIDogYSkpO1xuICAgIGlmIChpc1N0cmluZyhhcmdzWzBdKSkgYXJnc1swXSA9IGAke3ByZWZpeH0ke3RoaXMucHJlZml4fSAke2FyZ3NbMF19YDtcbiAgICByZXR1cm4gdGhpcy5sb2dnZXJbbHZsXShhcmdzKTtcbiAgfVxuXG4gIGNyZWF0ZShtb2R1bGVOYW1lKSB7XG4gICAgcmV0dXJuIG5ldyBMb2dnZXIodGhpcy5sb2dnZXIsIHtcbiAgICAgIC4uLnsgcHJlZml4OiBgJHt0aGlzLnByZWZpeH06JHttb2R1bGVOYW1lfTpgIH0sXG4gICAgICAuLi50aGlzLm9wdGlvbnMsXG4gICAgfSk7XG4gIH1cblxuICBjbG9uZShvcHRpb25zKSB7XG4gICAgb3B0aW9ucyA9IG9wdGlvbnMgfHwgdGhpcy5vcHRpb25zO1xuICAgIG9wdGlvbnMucHJlZml4ID0gb3B0aW9ucy5wcmVmaXggfHwgdGhpcy5wcmVmaXg7XG4gICAgcmV0dXJuIG5ldyBMb2dnZXIodGhpcy5sb2dnZXIsIG9wdGlvbnMpO1xuICB9XG59XG5cbmV4cG9ydCBkZWZhdWx0IG5ldyBMb2dnZXIoKTtcbiIsIi8vIHRoZSBsaXN0ZW5lcnMgcGFzc2VkIHRvIG9uY2UoKTogb2ZmKCkgbG9va3MgZm9yIHRoZWlyIHdyYXBwZXJzLCBhbmQgc3RheXMgTygxKSBmb3IgYWxsIG90aGVyc1xuY29uc3Qgb25jZUxpc3RlbmVycyA9IG5ldyBXZWFrU2V0KCk7XG5cbmNsYXNzIEV2ZW50RW1pdHRlciB7XG4gIGNvbnN0cnVjdG9yKCkge1xuICAgIC8vIFRoaXMgaXMgYW4gT2JqZWN0IGNvbnRhaW5pbmcgTWFwczpcbiAgICAvL1xuICAgIC8vIHsgW2V2ZW50OiBzdHJpbmddOiBNYXA8bGlzdGVuZXI6IGZ1bmN0aW9uLCBudW1UaW1lc0FkZGVkOiBudW1iZXI+IH1cbiAgICAvL1xuICAgIC8vIFdlIHVzZSBhIE1hcCBmb3IgTygxKSBpbnNlcnRpb24vZGVsZXRpb24gYW5kIGJlY2F1c2UgaXQgY2FuIGhhdmUgZnVuY3Rpb25zIGFzIGtleXMuXG4gICAgLy9cbiAgICAvLyBXZSBrZWVwIHRyYWNrIG9mIG51bVRpbWVzQWRkZWQgKHRoZSBudW1iZXIgb2YgdGltZXMgaXQgd2FzIGFkZGVkKSBiZWNhdXNlIGlmIHlvdSBhdHRhY2ggdGhlIHNhbWUgbGlzdGVuZXIgdHdpY2UsXG4gICAgLy8gd2Ugc2hvdWxkIGFjdHVhbGx5IGNhbGwgaXQgdHdpY2UgZm9yIGVhY2ggZW1pdHRlZCBldmVudC5cbiAgICB0aGlzLm9ic2VydmVycyA9IHt9O1xuICB9XG5cbiAgb24oZXZlbnRzLCBsaXN0ZW5lcikge1xuICAgIGV2ZW50cy5zcGxpdCgnICcpLmZvckVhY2goKGV2ZW50KSA9PiB7XG4gICAgICBpZiAoIXRoaXMub2JzZXJ2ZXJzW2V2ZW50XSkgdGhpcy5vYnNlcnZlcnNbZXZlbnRdID0gbmV3IE1hcCgpO1xuICAgICAgY29uc3QgbnVtTGlzdGVuZXJzID0gdGhpcy5vYnNlcnZlcnNbZXZlbnRdLmdldChsaXN0ZW5lcikgfHwgMDtcbiAgICAgIHRoaXMub2JzZXJ2ZXJzW2V2ZW50XS5zZXQobGlzdGVuZXIsIG51bUxpc3RlbmVycyArIDEpO1xuICAgIH0pO1xuICAgIHJldHVybiB0aGlzO1xuICB9XG5cbiAgb2ZmKGV2ZW50cywgbGlzdGVuZXIpIHtcbiAgICAvLyBsaWtlIG9uKCksIGEgc3RyaW5nIGxpc3RzIGV2ZW50cyBzZXBhcmF0ZWQgYnkgc3BhY2VzOyBhbnl0aGluZyBlbHNlIGlzIGxvb2tlZCB1cCBhcyBpdCBpc1xuICAgICh0eXBlb2YgZXZlbnRzID09PSAnc3RyaW5nJyA/IGV2ZW50cy5zcGxpdCgnICcpIDogW2V2ZW50c10pLmZvckVhY2goKGV2ZW50KSA9PiB7XG4gICAgICBpZiAoIXRoaXMub2JzZXJ2ZXJzW2V2ZW50XSkgcmV0dXJuO1xuICAgICAgaWYgKCFsaXN0ZW5lcikge1xuICAgICAgICBkZWxldGUgdGhpcy5vYnNlcnZlcnNbZXZlbnRdO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG5cbiAgICAgIHRoaXMub2JzZXJ2ZXJzW2V2ZW50XS5kZWxldGUobGlzdGVuZXIpO1xuICAgICAgaWYgKG9uY2VMaXN0ZW5lcnMuaGFzKGxpc3RlbmVyKSkge1xuICAgICAgICB0aGlzLm9ic2VydmVyc1tldmVudF0uZm9yRWFjaCgoXywgb2JzZXJ2ZXIpID0+IHtcbiAgICAgICAgICBpZiAob2JzZXJ2ZXIubGlzdGVuZXIgPT09IGxpc3RlbmVyKSB0aGlzLm9ic2VydmVyc1tldmVudF0uZGVsZXRlKG9ic2VydmVyKTtcbiAgICAgICAgfSk7XG4gICAgICB9XG4gICAgfSk7XG4gIH1cblxuICBvbmNlKGV2ZW50LCBsaXN0ZW5lcikge1xuICAgIGNvbnN0IHdyYXBwZXIgPSAoLi4uYXJncykgPT4ge1xuICAgICAgLy8gcmVtb3ZlZCBmaXJzdCwgc28gYSBsaXN0ZW5lciB0aGF0IGVtaXRzIHRoZSBzYW1lIGV2ZW50IGFnYWluIG9yIHRocm93cyBzdGlsbCBydW5zIG9uY2VcbiAgICAgIHRoaXMub2ZmKGV2ZW50LCB3cmFwcGVyKTtcbiAgICAgIGxpc3RlbmVyKC4uLmFyZ3MpO1xuICAgIH07XG4gICAgd3JhcHBlci5saXN0ZW5lciA9IGxpc3RlbmVyO1xuICAgIG9uY2VMaXN0ZW5lcnMuYWRkKGxpc3RlbmVyKTtcbiAgICB0aGlzLm9uKGV2ZW50LCB3cmFwcGVyKTtcbiAgICByZXR1cm4gdGhpcztcbiAgfVxuXG4gIGVtaXQoZXZlbnQsIC4uLmFyZ3MpIHtcbiAgICBpZiAodGhpcy5vYnNlcnZlcnNbZXZlbnRdKSB7XG4gICAgICBjb25zdCBjbG9uZWQgPSBBcnJheS5mcm9tKHRoaXMub2JzZXJ2ZXJzW2V2ZW50XS5lbnRyaWVzKCkpO1xuICAgICAgY2xvbmVkLmZvckVhY2goKFtvYnNlcnZlciwgbnVtVGltZXNBZGRlZF0pID0+IHtcbiAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBudW1UaW1lc0FkZGVkOyBpKyspIHtcbiAgICAgICAgICBvYnNlcnZlciguLi5hcmdzKTtcbiAgICAgICAgfVxuICAgICAgfSk7XG4gICAgfVxuXG4gICAgaWYgKHRoaXMub2JzZXJ2ZXJzWycqJ10pIHtcbiAgICAgIGNvbnN0IGNsb25lZCA9IEFycmF5LmZyb20odGhpcy5vYnNlcnZlcnNbJyonXS5lbnRyaWVzKCkpO1xuICAgICAgY2xvbmVkLmZvckVhY2goKFtvYnNlcnZlciwgbnVtVGltZXNBZGRlZF0pID0+IHtcbiAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBudW1UaW1lc0FkZGVkOyBpKyspIHtcbiAgICAgICAgICBvYnNlcnZlcihldmVudCwgLi4uYXJncyk7XG4gICAgICAgIH1cbiAgICAgIH0pO1xuICAgIH1cbiAgfVxufVxuXG5leHBvcnQgZGVmYXVsdCBFdmVudEVtaXR0ZXI7XG4iLCJpbXBvcnQgRXZlbnRFbWl0dGVyIGZyb20gJy4vRXZlbnRFbWl0dGVyLmpzJztcbmltcG9ydCBiYXNlTG9nZ2VyIGZyb20gJy4vbG9nZ2VyLmpzJztcbmltcG9ydCB7IGdldFBhdGgsIGRlZXBGaW5kLCBzZXRQYXRoLCBkZWVwRXh0ZW5kLCBpc1N0cmluZyB9IGZyb20gJy4vdXRpbHMuanMnO1xuXG4vLyBCdW5kbGVzIGFscmVhZHkgc2VlbiB3aXRoIGtleXMsIHNoYXJlZCBhY3Jvc3MgaW5zdGFuY2VzIHNvIFNTUiBzZXR1cHMgcmV1c2luZyB0aGUgc2FtZVxuLy8gcmVzb3VyY2VzIHNraXAgZW51bWVyYXRpbmcgbGFyZ2UgYnVuZGxlcyBvbiBldmVyeSBpbml0ICgjMjQ0OSkuIE9ubHkgXCJub24tZW1wdHlcIiBpcyBjYWNoZWQ6XG4vLyBubyBBUEkgcmVtb3ZlcyBzaW5nbGUga2V5cyBmcm9tIGEgYnVuZGxlLCBzbyBhIG5vbi1lbXB0eSBidW5kbGUgc3RheXMgbm9uLWVtcHR5LlxuLy8gcG9ueXRhaWw6IGEgYnVuZGxlIGVtcHRpZWQgYnkgaGFuZCB3aXRoIGBkZWxldGVgIG9uIGV2ZXJ5IGtleSBrZWVwcyBjb3VudGluZyBhcyBub24tZW1wdHlcbmNvbnN0IG5vbkVtcHR5QnVuZGxlcyA9IG5ldyBXZWFrU2V0KCk7XG5cbi8vIFRoZSBkb3R0ZWQgZm9ybSwgYWRkUmVzb3VyY2UoJ2VuLnRyYW5zbGF0aW9uLmtleScsIHZhbHVlKSwgd2FzIHJlbW92ZWQgaW4gdjI3OiB3aXRob3V0IHRoaXMgY2hlY2sgaXRzXG4vLyB2YWx1ZSB3b3VsZCBsYW5kIGluIG9wdGlvbnMubnMsIG9yIGFuIG9iamVjdCB3b3VsZCBhbmQgYnJlYWsgdGhlIG5leHQgbG9va3VwXG5jb25zdCBhc3NlcnRTZXBhcmF0ZUFyZ3VtZW50cyA9IChtZXRob2QsIC4uLmFyZ3MpID0+IHtcbiAgaWYgKGFyZ3Muc29tZSgoYSkgPT4gIWlzU3RyaW5nKGEpKSkge1xuICAgIHRocm93IG5ldyBUeXBlRXJyb3IoXG4gICAgICBgJHttZXRob2R9OiBwYXNzIGxhbmd1YWdlLCBuYW1lc3BhY2Uke21ldGhvZCA9PT0gJ2FkZFJlc291cmNlJyA/ICcgYW5kIGtleScgOiAnJ30gYXMgc2VwYXJhdGUgc3RyaW5nczsgdGhlIGRvdHRlZCBmb3JtICgnZW4udHJhbnNsYXRpb24ua2V5Jykgd2FzIHJlbW92ZWQgaW4gaTE4bmV4dCB2MjdgLFxuICAgICk7XG4gIH1cbn07XG5cbmNsYXNzIFJlc291cmNlU3RvcmUgZXh0ZW5kcyBFdmVudEVtaXR0ZXIge1xuICBjb25zdHJ1Y3RvcihcbiAgICBkYXRhLFxuICAgIG9wdGlvbnMgPSB7IG5zOiBbJ3RyYW5zbGF0aW9uJ10sIGRlZmF1bHROUzogJ3RyYW5zbGF0aW9uJyB9LFxuICAgIGxvZ2dlciA9IGJhc2VMb2dnZXIsXG4gICkge1xuICAgIHN1cGVyKCk7XG5cbiAgICB0aGlzLmRhdGEgPSBkYXRhIHx8IHt9O1xuICAgIHRoaXMub3B0aW9ucyA9IG9wdGlvbnM7XG4gICAgdGhpcy5sb2dnZXIgPSBsb2dnZXIuY3JlYXRlKCdyZXNvdXJjZVN0b3JlJyk7XG4gICAgaWYgKHRoaXMub3B0aW9ucy5rZXlTZXBhcmF0b3IgPT09IHVuZGVmaW5lZCkge1xuICAgICAgdGhpcy5vcHRpb25zLmtleVNlcGFyYXRvciA9ICcuJztcbiAgICB9XG4gICAgaWYgKHRoaXMub3B0aW9ucy5pZ25vcmVKU09OU3RydWN0dXJlID09PSB1bmRlZmluZWQpIHtcbiAgICAgIHRoaXMub3B0aW9ucy5pZ25vcmVKU09OU3RydWN0dXJlID0gdHJ1ZTtcbiAgICB9XG4gIH1cblxuICBhZGROYW1lc3BhY2VzKG5zKSB7XG4gICAgaWYgKCF0aGlzLm9wdGlvbnMubnMuaW5jbHVkZXMobnMpKSB7XG4gICAgICB0aGlzLm9wdGlvbnMubnMucHVzaChucyk7XG4gICAgfVxuICB9XG5cbiAgcmVtb3ZlTmFtZXNwYWNlcyhucykge1xuICAgIGNvbnN0IGluZGV4ID0gdGhpcy5vcHRpb25zLm5zLmluZGV4T2YobnMpO1xuICAgIGlmIChpbmRleCA+IC0xKSB7XG4gICAgICB0aGlzLm9wdGlvbnMubnMuc3BsaWNlKGluZGV4LCAxKTtcbiAgICB9XG4gIH1cblxuICBnZXRSZXNvdXJjZShsbmcsIG5zLCBrZXksIG9wdGlvbnMgPSB7fSkge1xuICAgIGNvbnN0IGtleVNlcGFyYXRvciA9XG4gICAgICBvcHRpb25zLmtleVNlcGFyYXRvciAhPT0gdW5kZWZpbmVkID8gb3B0aW9ucy5rZXlTZXBhcmF0b3IgOiB0aGlzLm9wdGlvbnMua2V5U2VwYXJhdG9yO1xuXG4gICAgY29uc3QgaWdub3JlSlNPTlN0cnVjdHVyZSA9XG4gICAgICBvcHRpb25zLmlnbm9yZUpTT05TdHJ1Y3R1cmUgIT09IHVuZGVmaW5lZFxuICAgICAgICA/IG9wdGlvbnMuaWdub3JlSlNPTlN0cnVjdHVyZVxuICAgICAgICA6IHRoaXMub3B0aW9ucy5pZ25vcmVKU09OU3RydWN0dXJlO1xuXG4gICAgLy8gQSBzcHJlYWQgaW50byBhbiBhcnJheSwgbm90IGludG8gcHVzaCgpOiBhcyBjYWxsIGFyZ3VtZW50cywgYSBrZXkgb2YgYWJvdXQgMTAwLDAwMCBzZWdtZW50c1xuICAgIC8vIHdlbnQgcGFzdCB0aGUgZW5naW5lJ3MgbGltaXQgYW5kIHQoKSB0aHJldyBgUmFuZ2VFcnJvcjogTWF4aW11bSBjYWxsIHN0YWNrIHNpemUgZXhjZWVkZWRgXG4gICAgbGV0IHBhdGggPSBbbG5nLCBuc107XG4gICAgaWYgKGtleSkge1xuICAgICAgaWYgKEFycmF5LmlzQXJyYXkoa2V5KSkge1xuICAgICAgICBwYXRoID0gW2xuZywgbnMsIC4uLmtleV07XG4gICAgICB9IGVsc2UgaWYgKGlzU3RyaW5nKGtleSkgJiYga2V5U2VwYXJhdG9yKSB7XG4gICAgICAgIHBhdGggPSBbbG5nLCBucywgLi4ua2V5LnNwbGl0KGtleVNlcGFyYXRvcildO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgcGF0aC5wdXNoKGtleSk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgY29uc3QgcmVzdWx0ID0gZ2V0UGF0aCh0aGlzLmRhdGEsIHBhdGgpO1xuICAgIC8vIGZhbHNlLCAwIGFuZCAnJyBhcmUgdmFsdWVzOyBudWxsIChub3QgYSB2YWxpZCBsb29rdXAgYnkgZGVmYXVsdCkgc3RpbGwgZmFsbHMgYmFjayB0byBhIGZsYXQga2V5XG4gICAgaWYgKHJlc3VsdCAhPSBudWxsIHx8ICFpZ25vcmVKU09OU3RydWN0dXJlIHx8ICFpc1N0cmluZyhrZXkpKSByZXR1cm4gcmVzdWx0O1xuXG4gICAgcmV0dXJuIGRlZXBGaW5kKHRoaXMuZGF0YT8uW2xuZ10/Lltuc10sIGtleSwga2V5U2VwYXJhdG9yKTtcbiAgfVxuXG4gIGFkZFJlc291cmNlKGxuZywgbnMsIGtleSwgdmFsdWUsIG9wdGlvbnMgPSB7IHNpbGVudDogZmFsc2UgfSkge1xuICAgIGFzc2VydFNlcGFyYXRlQXJndW1lbnRzKCdhZGRSZXNvdXJjZScsIGxuZywgbnMsIGtleSk7XG4gICAgY29uc3Qga2V5U2VwYXJhdG9yID1cbiAgICAgIG9wdGlvbnMua2V5U2VwYXJhdG9yICE9PSB1bmRlZmluZWQgPyBvcHRpb25zLmtleVNlcGFyYXRvciA6IHRoaXMub3B0aW9ucy5rZXlTZXBhcmF0b3I7XG5cbiAgICBsZXQgcGF0aCA9IFtsbmcsIG5zXTtcbiAgICBpZiAoa2V5KSBwYXRoID0gcGF0aC5jb25jYXQoa2V5U2VwYXJhdG9yID8ga2V5LnNwbGl0KGtleVNlcGFyYXRvcikgOiBrZXkpO1xuXG4gICAgdGhpcy5hZGROYW1lc3BhY2VzKG5zKTtcblxuICAgIHNldFBhdGgodGhpcy5kYXRhLCBwYXRoLCB2YWx1ZSk7XG5cbiAgICBpZiAoIW9wdGlvbnMuc2lsZW50KSB0aGlzLmVtaXQoJ2FkZGVkJywgbG5nLCBucywga2V5LCB2YWx1ZSk7XG4gIH1cblxuICBhZGRSZXNvdXJjZXMobG5nLCBucywgcmVzb3VyY2VzLCBvcHRpb25zID0geyBzaWxlbnQ6IGZhbHNlIH0pIHtcbiAgICBhc3NlcnRTZXBhcmF0ZUFyZ3VtZW50cygnYWRkUmVzb3VyY2VzJywgbG5nLCBucyk7XG4gICAgLy8gZXZlcnkgdmFsdWUsIGFzIGFkZFJlc291cmNlKCkgdGFrZXMgaXQgKG51bWJlcnMsIGJvb2xlYW5zIGFuZCBvYmplY3RzIHdlcmUgZHJvcHBlZClcbiAgICBPYmplY3Qua2V5cyhyZXNvdXJjZXMgfHwge30pLmZvckVhY2goKG0pID0+IHtcbiAgICAgIGlmIChtID09PSAnX19wcm90b19fJyB8fCBtID09PSAnY29uc3RydWN0b3InKSByZXR1cm47XG4gICAgICB0aGlzLmFkZFJlc291cmNlKGxuZywgbnMsIG0sIHJlc291cmNlc1ttXSwgeyBzaWxlbnQ6IHRydWUgfSk7XG4gICAgfSk7XG4gICAgaWYgKCFvcHRpb25zLnNpbGVudCkgdGhpcy5lbWl0KCdhZGRlZCcsIGxuZywgbnMsIHJlc291cmNlcyk7XG4gIH1cblxuICBhZGRSZXNvdXJjZUJ1bmRsZShcbiAgICBsbmcsXG4gICAgbnMsXG4gICAgcmVzb3VyY2VzLFxuICAgIGRlZXAsXG4gICAgb3ZlcndyaXRlLFxuICAgIG9wdGlvbnMgPSB7IHNpbGVudDogZmFsc2UsIHNraXBDb3B5OiBmYWxzZSB9LFxuICApIHtcbiAgICBhc3NlcnRTZXBhcmF0ZUFyZ3VtZW50cygnYWRkUmVzb3VyY2VCdW5kbGUnLCBsbmcsIG5zKTtcbiAgICBjb25zdCBwYXRoID0gW2xuZywgbnNdO1xuXG4gICAgdGhpcy5hZGROYW1lc3BhY2VzKG5zKTtcblxuICAgIGxldCBwYWNrID0gZ2V0UGF0aCh0aGlzLmRhdGEsIHBhdGgpIHx8IHt9O1xuXG4gICAgaWYgKCFvcHRpb25zLnNraXBDb3B5KSByZXNvdXJjZXMgPSBKU09OLnBhcnNlKEpTT04uc3RyaW5naWZ5KHJlc291cmNlcykpOyAvLyBtYWtlIGEgY29weSB0byBmaXggIzIwODFcblxuICAgIGlmIChkZWVwKSB7XG4gICAgICBkZWVwRXh0ZW5kKHBhY2ssIHJlc291cmNlcywgb3ZlcndyaXRlKTtcbiAgICB9IGVsc2Uge1xuICAgICAgcGFjayA9IHsgLi4ucGFjaywgLi4ucmVzb3VyY2VzIH07XG4gICAgfVxuXG4gICAgc2V0UGF0aCh0aGlzLmRhdGEsIHBhdGgsIHBhY2spO1xuXG4gICAgaWYgKCFvcHRpb25zLnNpbGVudCkgdGhpcy5lbWl0KCdhZGRlZCcsIGxuZywgbnMsIHJlc291cmNlcyk7XG4gIH1cblxuICByZW1vdmVSZXNvdXJjZUJ1bmRsZShsbmcsIG5zKSB7XG4gICAgaWYgKHRoaXMuaGFzUmVzb3VyY2VCdW5kbGUobG5nLCBucykpIHtcbiAgICAgIGRlbGV0ZSB0aGlzLmRhdGFbbG5nXVtuc107XG4gICAgfVxuICAgIHRoaXMucmVtb3ZlTmFtZXNwYWNlcyhucyk7XG5cbiAgICB0aGlzLmVtaXQoJ3JlbW92ZWQnLCBsbmcsIG5zKTtcbiAgfVxuXG4gIGhhc1Jlc291cmNlQnVuZGxlKGxuZywgbnMpIHtcbiAgICByZXR1cm4gdGhpcy5nZXRSZXNvdXJjZShsbmcsIG5zKSAhPT0gdW5kZWZpbmVkO1xuICB9XG5cbiAgZ2V0UmVzb3VyY2VCdW5kbGUobG5nLCBucykge1xuICAgIGlmICghbnMpIG5zID0gdGhpcy5vcHRpb25zLmRlZmF1bHROUztcbiAgICByZXR1cm4gdGhpcy5nZXRSZXNvdXJjZShsbmcsIG5zKTtcbiAgfVxuXG4gIGdldERhdGFCeUxhbmd1YWdlKGxuZykge1xuICAgIHJldHVybiB0aGlzLmRhdGFbbG5nXTtcbiAgfVxuXG4gIGhhc0xhbmd1YWdlU29tZVRyYW5zbGF0aW9ucyhsbmcpIHtcbiAgICBjb25zdCBkYXRhID0gdGhpcy5nZXREYXRhQnlMYW5ndWFnZShsbmcpO1xuICAgIGNvbnN0IG4gPSAoZGF0YSAmJiBPYmplY3Qua2V5cyhkYXRhKSkgfHwgW107XG4gICAgcmV0dXJuICEhbi5maW5kKCh2KSA9PiB7XG4gICAgICBjb25zdCBidW5kbGUgPSBkYXRhW3ZdO1xuICAgICAgaWYgKG5vbkVtcHR5QnVuZGxlcy5oYXMoYnVuZGxlKSkgcmV0dXJuIHRydWU7XG4gICAgICBpZiAoIWJ1bmRsZSB8fCBPYmplY3Qua2V5cyhidW5kbGUpLmxlbmd0aCA9PT0gMCkgcmV0dXJuIGZhbHNlO1xuICAgICAgaWYgKHR5cGVvZiBidW5kbGUgPT09ICdvYmplY3QnKSBub25FbXB0eUJ1bmRsZXMuYWRkKGJ1bmRsZSk7XG4gICAgICByZXR1cm4gdHJ1ZTtcbiAgICB9KTtcbiAgfVxuXG4gIHRvSlNPTigpIHtcbiAgICByZXR1cm4gdGhpcy5kYXRhO1xuICB9XG59XG5cbmV4cG9ydCBkZWZhdWx0IFJlc291cmNlU3RvcmU7XG4iLCJjb25zdCBQQVRIX0tFWSA9IFN5bWJvbCgnaTE4bmV4dC9QQVRIX0tFWScpO1xuXG5mdW5jdGlvbiBjcmVhdGVQcm94eSgpIHtcbiAgY29uc3Qgc3RhdGUgPSBbXTtcbiAgLy8gYE9iamVjdC5jcmVhdGUobnVsbClgIHRvIHByZXZlbnQgcHJvdG90eXBlIHBvbGx1dGlvblxuICBjb25zdCBoYW5kbGVyID0gT2JqZWN0LmNyZWF0ZShudWxsKTtcbiAgbGV0IHByb3h5O1xuICBoYW5kbGVyLmdldCA9ICh0YXJnZXQsIGtleSkgPT4ge1xuICAgIHByb3h5Py5yZXZva2U/LigpO1xuICAgIGlmIChrZXkgPT09IFBBVEhfS0VZKSByZXR1cm4gc3RhdGU7XG4gICAgc3RhdGUucHVzaChrZXkpO1xuICAgIHByb3h5ID0gUHJveHkucmV2b2NhYmxlKHRhcmdldCwgaGFuZGxlcik7XG4gICAgcmV0dXJuIHByb3h5LnByb3h5O1xuICB9O1xuICByZXR1cm4gUHJveHkucmV2b2NhYmxlKE9iamVjdC5jcmVhdGUobnVsbCksIGhhbmRsZXIpLnByb3h5O1xufVxuXG5leHBvcnQgZGVmYXVsdCBmdW5jdGlvbiBrZXlzRnJvbVNlbGVjdG9yKHNlbGVjdG9yLCBvcHRzKSB7XG4gIGNvbnN0IHsgW1BBVEhfS0VZXTogcGF0aCB9ID0gc2VsZWN0b3IoY3JlYXRlUHJveHkoKSk7XG5cbiAgLy8ga2V5U2VwYXJhdG9yOiBmYWxzZSBqb2lucyB3aXRoICcuJywgYXMgZ2V0Rml4ZWRUKCkgam9pbnMgYSBrZXkgcHJlZml4OiBgJC5hLmJgIGlzIHRoZSBmbGF0IGtleSAnYS5iJ1xuICAvLyAoam9pbmVkIHdpdGggZmFsc2UgaXQgd2FzICdhZmFsc2ViJylcbiAgY29uc3Qga2V5U2VwYXJhdG9yID0gb3B0cz8ua2V5U2VwYXJhdG9yIHx8ICcuJztcbiAgY29uc3QgbnNTZXBhcmF0b3IgPSBvcHRzPy5uc1NlcGFyYXRvciA/PyAnOic7XG4gIGNvbnN0IHN0cmljdCA9IG9wdHM/LmVuYWJsZVNlbGVjdG9yID09PSAnc3RyaWN0JztcblxuICAvLyBEZWZhdWx0IG1vZGUgKHYyNS44LjE5KTogd2hlbiBgbnNgIGlzIGFuIGFycmF5IG9mIHR3byBvciBtb3JlIG5hbWVzcGFjZXMsXG4gIC8vIEdldFNvdXJjZSBleHBvc2VzIHRoZSBwcmltYXJ5IG5hbWVzcGFjZSdzIGtleXMgZmxhdCBvbiBgJGAsIHdoaWxlIHNlY29uZGFyeVxuICAvLyBuYW1lc3BhY2VzIGFyZSBodW5nIG9mZiBgJGAgdW5kZXIgdGhlaXIgb3duIG5hbWUgKGUuZy4gYCQubnMzLmZyb21OczNgKS5cbiAgLy8gT25seSBhIGxlYWRpbmcgc2VnbWVudCBlcXVhbCB0byBhICpzZWNvbmRhcnkqIG5hbWVzcGFjZSBpcyByZXdyaXR0ZW4uXG4gIC8vIFNpbmdsZS1zdHJpbmcgbnMgYW5kIHByaW1hcnktcHJlZml4ZWQgcGF0aHMgc3RheSBmbGF0IChwcmVzZXJ2ZXMgIzI0MDUpLlxuICAvL1xuICAvLyBTdHJpY3QgbW9kZTogYE5zUmVzb3VyY2VgIGRyb3BzIGl0cyBmbGF0dGVuZWQtcHJpbWFyeSBmb3JtIGF0IHRoZSB0eXBlXG4gIC8vIGxldmVsIOKAlCBgJGAgZXhwb3NlcyBuYW1lc3BhY2VzIHVuaWZvcm1seSwgcHJpbWFyeSBpbmNsdWRlZC4gU28gYHBhdGhbMF1gXG4gIC8vIGlzICphbHdheXMqIGEgbmFtZXNwYWNlIGlkZW50aWZpZXIgd2hlbiBpdCBtYXRjaGVzIHRoZSBzY29wZSdzIG5zIGxpc3QsXG4gIC8vIGFuZCB3ZSByZXdyaXRlIHRvIGBuczxzZXA+cmVzdGAgcmVnYXJkbGVzcyBvZiBzaW5nbGUvbXVsdGktbnMgc2NvcGUgYW5kXG4gIC8vIHJlZ2FyZGxlc3Mgb2YgcHJpbWFyeSB2cyBzZWNvbmRhcnkuIFNlZSAjMjQyOS5cbiAgaWYgKHBhdGgubGVuZ3RoID4gMSAmJiBuc1NlcGFyYXRvcikge1xuICAgIGNvbnN0IG5zID0gb3B0cz8ubnM7XG4gICAgY29uc3QgbnNMaXN0ID0gc3RyaWN0XG4gICAgICA/IEFycmF5LmlzQXJyYXkobnMpXG4gICAgICAgID8gbnNcbiAgICAgICAgOiBuc1xuICAgICAgICAgID8gW25zXVxuICAgICAgICAgIDogbnVsbFxuICAgICAgOiBBcnJheS5pc0FycmF5KG5zKVxuICAgICAgICA/IG5zXG4gICAgICAgIDogbnVsbDtcblxuICAgIGlmIChuc0xpc3QpIHtcbiAgICAgIGNvbnN0IGNhbmRpZGF0ZXMgPSBzdHJpY3QgPyBuc0xpc3QgOiBuc0xpc3QubGVuZ3RoID4gMSA/IG5zTGlzdC5zbGljZSgxKSA6IFtdO1xuICAgICAgaWYgKGNhbmRpZGF0ZXMuaW5jbHVkZXMocGF0aFswXSkpIHtcbiAgICAgICAgcmV0dXJuIGAke3BhdGhbMF19JHtuc1NlcGFyYXRvcn0ke3BhdGguc2xpY2UoMSkuam9pbihrZXlTZXBhcmF0b3IpfWA7XG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIHBhdGguam9pbihrZXlTZXBhcmF0b3IpO1xufVxuIiwiaW1wb3J0IGJhc2VMb2dnZXIgZnJvbSAnLi9sb2dnZXIuanMnO1xuaW1wb3J0IEV2ZW50RW1pdHRlciBmcm9tICcuL0V2ZW50RW1pdHRlci5qcyc7XG5pbXBvcnQgeyBjb3B5IGFzIHV0aWxzQ29weSwgbG9va3NMaWtlT2JqZWN0UGF0aCwgaXNTdHJpbmcgfSBmcm9tICcuL3V0aWxzLmpzJztcbmltcG9ydCBrZXlzRnJvbVNlbGVjdG9yIGZyb20gJy4vc2VsZWN0b3IuanMnO1xuXG4vLyAwbiB0b286IGEgQmlnSW50IGNvdW50IGxvb2tzIHVwIHRoZSBfemVybyBmb3JtIGFzIDAgZG9lc1xuY29uc3QgaXNaZXJvQ291bnQgPSAoY291bnQpID0+IGNvdW50ID09PSAwIHx8ICh0eXBlb2YgY291bnQgPT09ICdiaWdpbnQnICYmICFjb3VudCk7XG5cbmNvbnN0IHNob3VsZEhhbmRsZUFzT2JqZWN0ID0gKHJlcykgPT5cbiAgIWlzU3RyaW5nKHJlcykgJiYgdHlwZW9mIHJlcyAhPT0gJ2Jvb2xlYW4nICYmIHR5cGVvZiByZXMgIT09ICdudW1iZXInO1xuXG5jbGFzcyBUcmFuc2xhdG9yIGV4dGVuZHMgRXZlbnRFbWl0dGVyIHtcbiAgY29uc3RydWN0b3Ioc2VydmljZXMsIG9wdGlvbnMgPSB7fSkge1xuICAgIHN1cGVyKCk7XG5cbiAgICB1dGlsc0NvcHkoXG4gICAgICBbXG4gICAgICAgICdyZXNvdXJjZVN0b3JlJyxcbiAgICAgICAgJ2xhbmd1YWdlVXRpbHMnLFxuICAgICAgICAncGx1cmFsUmVzb2x2ZXInLFxuICAgICAgICAnaW50ZXJwb2xhdG9yJyxcbiAgICAgICAgJ2JhY2tlbmRDb25uZWN0b3InLFxuICAgICAgICAnaTE4bkZvcm1hdCcsXG4gICAgICAgICd1dGlscycsXG4gICAgICAgICdwb3N0UHJvY2Vzc29ycycsXG4gICAgICBdLFxuICAgICAgc2VydmljZXMsXG4gICAgICB0aGlzLFxuICAgICk7XG5cbiAgICB0aGlzLm9wdGlvbnMgPSBvcHRpb25zO1xuICAgIGlmICh0aGlzLm9wdGlvbnMua2V5U2VwYXJhdG9yID09PSB1bmRlZmluZWQpIHtcbiAgICAgIHRoaXMub3B0aW9ucy5rZXlTZXBhcmF0b3IgPSAnLic7XG4gICAgfVxuXG4gICAgdGhpcy5sb2dnZXIgPSAoc2VydmljZXMubG9nZ2VyIHx8IGJhc2VMb2dnZXIpLmNyZWF0ZSgndHJhbnNsYXRvcicpO1xuXG4gICAgdGhpcy5jaGVja2VkTG9hZGVkRm9yID0ge307XG4gIH1cblxuICBjaGFuZ2VMYW5ndWFnZShsbmcpIHtcbiAgICBpZiAobG5nKSB0aGlzLmxhbmd1YWdlID0gbG5nO1xuICB9XG5cbiAgZXhpc3RzKGtleSwgbyA9IHsgaW50ZXJwb2xhdGlvbjoge30gfSkge1xuICAgIGNvbnN0IG9wdCA9IHsgLi4ubyB9O1xuICAgIGlmIChrZXkgPT0gbnVsbCkgcmV0dXJuIGZhbHNlO1xuICAgIGNvbnN0IHJlc29sdmVkID0gdGhpcy5yZXNvbHZlKGtleSwgb3B0KTtcblxuICAgIC8vIElmIG5vIHJlc291cmNlIGZvdW5kLCByZXR1cm4gZmFsc2VcbiAgICBpZiAocmVzb2x2ZWQ/LnJlcyA9PT0gdW5kZWZpbmVkKSByZXR1cm4gZmFsc2U7XG5cbiAgICAvLyBDaGVjayBpZiB0aGUgcmVzb2x2ZWQgcmVzb3VyY2UgaXMgYW4gb2JqZWN0XG4gICAgY29uc3QgaXNPYmplY3QgPSBzaG91bGRIYW5kbGVBc09iamVjdChyZXNvbHZlZC5yZXMpO1xuXG4gICAgLy8gSWYgcmV0dXJuT2JqZWN0cyBpcyBleHBsaWNpdGx5IHNldCB0byBmYWxzZSBhbmQgdGhlIHJlc291cmNlIGlzIGFuIG9iamVjdCwgcmV0dXJuIGZhbHNlXG4gICAgaWYgKG9wdC5yZXR1cm5PYmplY3RzID09PSBmYWxzZSAmJiBpc09iamVjdCkge1xuICAgICAgcmV0dXJuIGZhbHNlO1xuICAgIH1cblxuICAgIC8vIE90aGVyd2lzZSByZXR1cm4gdHJ1ZSAocmVzb3VyY2UgZXhpc3RzKVxuICAgIHJldHVybiB0cnVlO1xuICB9XG5cbiAgZXh0cmFjdEZyb21LZXkoa2V5LCBvcHQpIHtcbiAgICBsZXQgbnNTZXBhcmF0b3IgPSBvcHQubnNTZXBhcmF0b3IgIT09IHVuZGVmaW5lZCA/IG9wdC5uc1NlcGFyYXRvciA6IHRoaXMub3B0aW9ucy5uc1NlcGFyYXRvcjtcbiAgICBpZiAobnNTZXBhcmF0b3IgPT09IHVuZGVmaW5lZCkgbnNTZXBhcmF0b3IgPSAnOic7XG5cbiAgICBjb25zdCBrZXlTZXBhcmF0b3IgPVxuICAgICAgb3B0LmtleVNlcGFyYXRvciAhPT0gdW5kZWZpbmVkID8gb3B0LmtleVNlcGFyYXRvciA6IHRoaXMub3B0aW9ucy5rZXlTZXBhcmF0b3I7XG5cbiAgICBsZXQgbmFtZXNwYWNlcyA9IG9wdC5ucyB8fCB0aGlzLm9wdGlvbnMuZGVmYXVsdE5TIHx8IFtdO1xuICAgIGNvbnN0IHdvdWxkQ2hlY2tGb3JOc0luS2V5ID0gbnNTZXBhcmF0b3IgJiYga2V5LmluY2x1ZGVzKG5zU2VwYXJhdG9yKTtcbiAgICAvLyBPbmx5IHJlYWQgZm9yIGEga2V5IHdpdGggdGhlIG5hbWVzcGFjZSBzZXBhcmF0b3I6IHNraXAgdGhlIHJlZ2V4IGZvciBldmVyeSBvdGhlciBrZXkuXG4gICAgY29uc3Qgc2VlbXNOYXR1cmFsTGFuZ3VhZ2UgPVxuICAgICAgd291bGRDaGVja0Zvck5zSW5LZXkgJiZcbiAgICAgICF0aGlzLm9wdGlvbnMudXNlckRlZmluZWRLZXlTZXBhcmF0b3IgJiZcbiAgICAgICFvcHQua2V5U2VwYXJhdG9yICYmXG4gICAgICAhdGhpcy5vcHRpb25zLnVzZXJEZWZpbmVkTnNTZXBhcmF0b3IgJiZcbiAgICAgICFvcHQubnNTZXBhcmF0b3IgJiZcbiAgICAgICFsb29rc0xpa2VPYmplY3RQYXRoKGtleSwgbnNTZXBhcmF0b3IsIGtleVNlcGFyYXRvcik7XG4gICAgaWYgKHdvdWxkQ2hlY2tGb3JOc0luS2V5ICYmICFzZWVtc05hdHVyYWxMYW5ndWFnZSkge1xuICAgICAgY29uc3QgbSA9IGtleS5tYXRjaCh0aGlzLmludGVycG9sYXRvci5uZXN0aW5nUmVnZXhwKTtcbiAgICAgIGlmIChtICYmIG0ubGVuZ3RoID4gMCkge1xuICAgICAgICByZXR1cm4ge1xuICAgICAgICAgIGtleSxcbiAgICAgICAgICBuYW1lc3BhY2VzOiBpc1N0cmluZyhuYW1lc3BhY2VzKSA/IFtuYW1lc3BhY2VzXSA6IG5hbWVzcGFjZXMsXG4gICAgICAgIH07XG4gICAgICB9XG4gICAgICBjb25zdCBwYXJ0cyA9IGtleS5zcGxpdChuc1NlcGFyYXRvcik7XG4gICAgICBpZiAoXG4gICAgICAgIG5zU2VwYXJhdG9yICE9PSBrZXlTZXBhcmF0b3IgfHxcbiAgICAgICAgKG5zU2VwYXJhdG9yID09PSBrZXlTZXBhcmF0b3IgJiYgdGhpcy5vcHRpb25zLm5zLmluY2x1ZGVzKHBhcnRzWzBdKSlcbiAgICAgIClcbiAgICAgICAgbmFtZXNwYWNlcyA9IHBhcnRzLnNoaWZ0KCk7XG4gICAgICAvLyBmbGF0IGtleXMgKGtleVNlcGFyYXRvcjogZmFsc2UpIGtlZXAgdGhlIHRleHQgYWZ0ZXIgdGhlIG5hbWVzcGFjZSBhcyBpdCBpcywgbm90IGpvaW5lZCB3aXRoICdmYWxzZSdcbiAgICAgIGtleSA9IHBhcnRzLmpvaW4oa2V5U2VwYXJhdG9yID09PSBmYWxzZSA/IG5zU2VwYXJhdG9yIDoga2V5U2VwYXJhdG9yKTtcbiAgICB9XG5cbiAgICByZXR1cm4ge1xuICAgICAga2V5LFxuICAgICAgbmFtZXNwYWNlczogaXNTdHJpbmcobmFtZXNwYWNlcykgPyBbbmFtZXNwYWNlc10gOiBuYW1lc3BhY2VzLFxuICAgIH07XG4gIH1cblxuICB0cmFuc2xhdGUoa2V5cywgbywgbGFzdEtleSkge1xuICAgIGxldCBvcHQgPSB0eXBlb2YgbyA9PT0gJ29iamVjdCcgPyB7IC4uLm8gfSA6IG87XG4gICAgaWYgKHR5cGVvZiBvcHQgIT09ICdvYmplY3QnICYmIHRoaXMub3B0aW9ucy5vdmVybG9hZFRyYW5zbGF0aW9uT3B0aW9uSGFuZGxlcikge1xuICAgICAgb3B0ID0gdGhpcy5vcHRpb25zLm92ZXJsb2FkVHJhbnNsYXRpb25PcHRpb25IYW5kbGVyKGFyZ3VtZW50cyk7XG4gICAgfVxuICAgIGlmICh0eXBlb2Ygb3B0ID09PSAnb2JqZWN0Jykgb3B0ID0geyAuLi5vcHQgfTtcbiAgICBpZiAoIW9wdCkgb3B0ID0ge307XG5cbiAgICAvLyBub24gdmFsaWQga2V5cyBoYW5kbGluZ1xuICAgIGlmIChrZXlzID09IG51bGwgLyogfHwga2V5cyA9PT0gJycgKi8pIHJldHVybiAnJztcbiAgICBpZiAodHlwZW9mIGtleXMgPT09ICdmdW5jdGlvbicpIGtleXMgPSBrZXlzRnJvbVNlbGVjdG9yKGtleXMsIHsgLi4udGhpcy5vcHRpb25zLCAuLi5vcHQgfSk7XG4gICAgaWYgKCFBcnJheS5pc0FycmF5KGtleXMpKSBrZXlzID0gW1N0cmluZyhrZXlzKV07XG4gICAga2V5cyA9IGtleXMubWFwKChrKSA9PlxuICAgICAgdHlwZW9mIGsgPT09ICdmdW5jdGlvbicgPyBrZXlzRnJvbVNlbGVjdG9yKGssIHsgLi4udGhpcy5vcHRpb25zLCAuLi5vcHQgfSkgOiBTdHJpbmcoayksXG4gICAgKTtcblxuICAgIGNvbnN0IHJldHVybkRldGFpbHMgPVxuICAgICAgb3B0LnJldHVybkRldGFpbHMgIT09IHVuZGVmaW5lZCA/IG9wdC5yZXR1cm5EZXRhaWxzIDogdGhpcy5vcHRpb25zLnJldHVybkRldGFpbHM7XG5cbiAgICAvLyBzZXBhcmF0b3JzXG4gICAgY29uc3Qga2V5U2VwYXJhdG9yID1cbiAgICAgIG9wdC5rZXlTZXBhcmF0b3IgIT09IHVuZGVmaW5lZCA/IG9wdC5rZXlTZXBhcmF0b3IgOiB0aGlzLm9wdGlvbnMua2V5U2VwYXJhdG9yO1xuXG4gICAgLy8gZ2V0IG5hbWVzcGFjZShzKVxuICAgIGNvbnN0IHsga2V5LCBuYW1lc3BhY2VzIH0gPSB0aGlzLmV4dHJhY3RGcm9tS2V5KGtleXNba2V5cy5sZW5ndGggLSAxXSwgb3B0KTtcbiAgICBjb25zdCBuYW1lc3BhY2UgPSBuYW1lc3BhY2VzW25hbWVzcGFjZXMubGVuZ3RoIC0gMV07XG5cbiAgICBsZXQgbnNTZXBhcmF0b3IgPSBvcHQubnNTZXBhcmF0b3IgIT09IHVuZGVmaW5lZCA/IG9wdC5uc1NlcGFyYXRvciA6IHRoaXMub3B0aW9ucy5uc1NlcGFyYXRvcjtcbiAgICBpZiAobnNTZXBhcmF0b3IgPT09IHVuZGVmaW5lZCkgbnNTZXBhcmF0b3IgPSAnOic7XG5cbiAgICAvLyByZXR1cm4ga2V5IG9uIENJTW9kZVxuICAgIGNvbnN0IGxuZyA9IG9wdC5sbmcgfHwgdGhpcy5sYW5ndWFnZTtcbiAgICBjb25zdCBhcHBlbmROYW1lc3BhY2VUb0NJTW9kZSA9XG4gICAgICBvcHQuYXBwZW5kTmFtZXNwYWNlVG9DSU1vZGUgfHwgdGhpcy5vcHRpb25zLmFwcGVuZE5hbWVzcGFjZVRvQ0lNb2RlO1xuICAgIGlmIChsbmc/LnRvTG93ZXJDYXNlKCkgPT09ICdjaW1vZGUnKSB7XG4gICAgICBpZiAoYXBwZW5kTmFtZXNwYWNlVG9DSU1vZGUpIHtcbiAgICAgICAgaWYgKHJldHVybkRldGFpbHMpIHtcbiAgICAgICAgICByZXR1cm4ge1xuICAgICAgICAgICAgcmVzOiBgJHtuYW1lc3BhY2V9JHtuc1NlcGFyYXRvcn0ke2tleX1gLFxuICAgICAgICAgICAgdXNlZEtleToga2V5LFxuICAgICAgICAgICAgZXhhY3RVc2VkS2V5OiBrZXksXG4gICAgICAgICAgICB1c2VkTG5nOiBsbmcsXG4gICAgICAgICAgICB1c2VkTlM6IG5hbWVzcGFjZSxcbiAgICAgICAgICAgIHVzZWRQYXJhbXM6IHRoaXMuZ2V0VXNlZFBhcmFtc0RldGFpbHMob3B0KSxcbiAgICAgICAgICB9O1xuICAgICAgICB9XG4gICAgICAgIHJldHVybiBgJHtuYW1lc3BhY2V9JHtuc1NlcGFyYXRvcn0ke2tleX1gO1xuICAgICAgfVxuXG4gICAgICBpZiAocmV0dXJuRGV0YWlscykge1xuICAgICAgICByZXR1cm4ge1xuICAgICAgICAgIHJlczoga2V5LFxuICAgICAgICAgIHVzZWRLZXk6IGtleSxcbiAgICAgICAgICBleGFjdFVzZWRLZXk6IGtleSxcbiAgICAgICAgICB1c2VkTG5nOiBsbmcsXG4gICAgICAgICAgdXNlZE5TOiBuYW1lc3BhY2UsXG4gICAgICAgICAgdXNlZFBhcmFtczogdGhpcy5nZXRVc2VkUGFyYW1zRGV0YWlscyhvcHQpLFxuICAgICAgICB9O1xuICAgICAgfVxuICAgICAgcmV0dXJuIGtleTtcbiAgICB9XG5cbiAgICAvLyByZXNvbHZlIGZyb20gc3RvcmVcbiAgICBjb25zdCByZXNvbHZlZCA9IHRoaXMucmVzb2x2ZShrZXlzLCBvcHQpO1xuICAgIGxldCByZXMgPSByZXNvbHZlZD8ucmVzO1xuICAgIGNvbnN0IHJlc1VzZWRLZXkgPSByZXNvbHZlZD8udXNlZEtleSB8fCBrZXk7XG4gICAgY29uc3QgcmVzRXhhY3RVc2VkS2V5ID0gcmVzb2x2ZWQ/LmV4YWN0VXNlZEtleSB8fCBrZXk7XG5cbiAgICBjb25zdCBub09iamVjdCA9IFsnW29iamVjdCBOdW1iZXJdJywgJ1tvYmplY3QgRnVuY3Rpb25dJywgJ1tvYmplY3QgUmVnRXhwXSddO1xuICAgIGNvbnN0IGpvaW5BcnJheXMgPSBvcHQuam9pbkFycmF5cyAhPT0gdW5kZWZpbmVkID8gb3B0LmpvaW5BcnJheXMgOiB0aGlzLm9wdGlvbnMuam9pbkFycmF5cztcblxuICAgIC8vIG9iamVjdFxuICAgIGNvbnN0IGhhbmRsZUFzT2JqZWN0SW5JMThuRm9ybWF0ID0gIXRoaXMuaTE4bkZvcm1hdCB8fCB0aGlzLmkxOG5Gb3JtYXQuaGFuZGxlQXNPYmplY3Q7XG4gICAgY29uc3QgbmVlZHNQbHVyYWxIYW5kbGluZyA9IG9wdC5jb3VudCAhPT0gdW5kZWZpbmVkICYmICFpc1N0cmluZyhvcHQuY291bnQpO1xuICAgIGNvbnN0IGhhc0RlZmF1bHRWYWx1ZSA9IFRyYW5zbGF0b3IuaGFzRGVmYXVsdFZhbHVlKG9wdCk7XG4gICAgY29uc3QgZGVmYXVsdFZhbHVlU3VmZml4ID0gbmVlZHNQbHVyYWxIYW5kbGluZ1xuICAgICAgPyB0aGlzLnBsdXJhbFJlc29sdmVyLmdldFN1ZmZpeChsbmcsIG9wdC5jb3VudCwgb3B0KVxuICAgICAgOiAnJztcbiAgICBjb25zdCBkZWZhdWx0VmFsdWVTdWZmaXhPcmRpbmFsRmFsbGJhY2sgPVxuICAgICAgb3B0Lm9yZGluYWwgJiYgbmVlZHNQbHVyYWxIYW5kbGluZ1xuICAgICAgICA/IHRoaXMucGx1cmFsUmVzb2x2ZXIuZ2V0U3VmZml4KGxuZywgb3B0LmNvdW50LCB7IG9yZGluYWw6IGZhbHNlIH0pXG4gICAgICAgIDogJyc7XG4gICAgY29uc3QgbmVlZHNaZXJvU3VmZml4TG9va3VwID0gbmVlZHNQbHVyYWxIYW5kbGluZyAmJiAhb3B0Lm9yZGluYWwgJiYgaXNaZXJvQ291bnQob3B0LmNvdW50KTtcbiAgICBjb25zdCBzZXAgPSB0aGlzLm9wdGlvbnMucGx1cmFsU2VwYXJhdG9yO1xuICAgIC8vIGxpa2UgdGhlIGxvb2t1cDogdGhlIHBsYWluIGRlZmF1bHQgdmFsdWUgZmlyc3QsIHRoZW4gdGhlIFwib3RoZXJcIiBmb3JtXG4gICAgY29uc3Qgb3RoZXJEZWZhdWx0VmFsdWUgPVxuICAgICAgb3B0LmRlZmF1bHRWYWx1ZSA/P1xuICAgICAgKG5lZWRzUGx1cmFsSGFuZGxpbmdcbiAgICAgICAgPyBvcHRbYGRlZmF1bHRWYWx1ZSR7b3B0Lm9yZGluYWwgPyBgJHtzZXB9b3JkaW5hbCR7c2VwfWAgOiBzZXB9b3RoZXJgXVxuICAgICAgICA6IHVuZGVmaW5lZCk7XG4gICAgY29uc3QgY291bnREZWZhdWx0VmFsdWUgPVxuICAgICAgb3B0W2BkZWZhdWx0VmFsdWUke2RlZmF1bHRWYWx1ZVN1ZmZpeH1gXSA/P1xuICAgICAgb3B0W2BkZWZhdWx0VmFsdWUke2RlZmF1bHRWYWx1ZVN1ZmZpeE9yZGluYWxGYWxsYmFja31gXSA/P1xuICAgICAgb3RoZXJEZWZhdWx0VmFsdWU7XG4gICAgY29uc3QgZGVmYXVsdFZhbHVlID1cbiAgICAgIChuZWVkc1plcm9TdWZmaXhMb29rdXAgPyBvcHRbYGRlZmF1bHRWYWx1ZSR7c2VwfXplcm9gXSA6IHVuZGVmaW5lZCkgPz8gY291bnREZWZhdWx0VmFsdWU7XG5cbiAgICBsZXQgcmVzRm9yT2JqSG5kbCA9IHJlcztcbiAgICBpZiAoaGFuZGxlQXNPYmplY3RJbkkxOG5Gb3JtYXQgJiYgIXJlcyAmJiBoYXNEZWZhdWx0VmFsdWUpIHtcbiAgICAgIHJlc0Zvck9iakhuZGwgPSBkZWZhdWx0VmFsdWU7XG4gICAgfVxuXG4gICAgY29uc3QgaGFuZGxlQXNPYmplY3QgPSBzaG91bGRIYW5kbGVBc09iamVjdChyZXNGb3JPYmpIbmRsKTtcbiAgICBjb25zdCByZXNUeXBlID0gT2JqZWN0LnByb3RvdHlwZS50b1N0cmluZy5hcHBseShyZXNGb3JPYmpIbmRsKTtcblxuICAgIGNvbnN0IGlzT2JqZWN0SGl0ID1cbiAgICAgIGhhbmRsZUFzT2JqZWN0SW5JMThuRm9ybWF0ICYmXG4gICAgICByZXNGb3JPYmpIbmRsICYmXG4gICAgICBoYW5kbGVBc09iamVjdCAmJlxuICAgICAgIW5vT2JqZWN0LmluY2x1ZGVzKHJlc1R5cGUpICYmXG4gICAgICAhKGlzU3RyaW5nKGpvaW5BcnJheXMpICYmIEFycmF5LmlzQXJyYXkocmVzRm9yT2JqSG5kbCkpO1xuICAgIC8vIGFuIG9iamVjdCBvciBhcnJheSB3aXRob3V0IHJldHVybk9iamVjdHM6IHdoYXQgcmV0dXJuZWRPYmplY3RIYW5kbGVyIHJldHVybnMsIGVsc2UgaXQgaXMgaGFuZGxlZFxuICAgIC8vIGxpa2UgYSBtaXNzaW5nIGtleSBiZWxvdyAodGhlIGRlZmF1bHQgdmFsdWUsIGVsc2UgdGhlIGtleSksIHdpdGhvdXQgc2F2aW5nIGl0LCBhcyB0aGUga2V5IGV4aXN0c1xuICAgIGNvbnN0IG9iamVjdE5vdFJldHVybmVkID0gaXNPYmplY3RIaXQgJiYgIW9wdC5yZXR1cm5PYmplY3RzICYmICF0aGlzLm9wdGlvbnMucmV0dXJuT2JqZWN0cztcbiAgICBpZiAob2JqZWN0Tm90UmV0dXJuZWQgJiYgdGhpcy5vcHRpb25zLnJldHVybmVkT2JqZWN0SGFuZGxlcikge1xuICAgICAgY29uc3QgciA9IHRoaXMub3B0aW9ucy5yZXR1cm5lZE9iamVjdEhhbmRsZXIocmVzVXNlZEtleSwgcmVzRm9yT2JqSG5kbCwge1xuICAgICAgICAuLi5vcHQsXG4gICAgICAgIG5zOiBuYW1lc3BhY2VzLFxuICAgICAgfSk7XG4gICAgICBpZiAocmV0dXJuRGV0YWlscykge1xuICAgICAgICByZXNvbHZlZC5yZXMgPSByO1xuICAgICAgICByZXNvbHZlZC51c2VkUGFyYW1zID0gdGhpcy5nZXRVc2VkUGFyYW1zRGV0YWlscyhvcHQpO1xuICAgICAgICByZXR1cm4gcmVzb2x2ZWQ7XG4gICAgICB9XG4gICAgICByZXR1cm4gcjtcbiAgICB9XG4gICAgaWYgKG9iamVjdE5vdFJldHVybmVkKSB7XG4gICAgICB0aGlzLmxvZ2dlci53YXJuKCdhY2Nlc3NpbmcgYW4gb2JqZWN0IC0gYnV0IHJldHVybk9iamVjdHMgb3B0aW9ucyBpcyBub3QgZW5hYmxlZCEnKTtcbiAgICB9XG5cbiAgICBpZiAoaXNPYmplY3RIaXQgJiYgIW9iamVjdE5vdFJldHVybmVkKSB7XG4gICAgICAvLyBpZiB3ZSBnb3QgYSBzZXBhcmF0b3Igd2UgbG9vcCBvdmVyIGNoaWxkcmVuIC0gZWxzZSB3ZSBqdXN0IHJldHVybiBvYmplY3QgYXMgaXNcbiAgICAgIC8vIGFzIGhhdmluZyBpdCBzZXQgdG8gZmFsc2UgbWVhbnMgbm8gaGllcmFyY2h5IHNvIG5vIGxvb2t1cCBmb3IgbmVzdGVkIHZhbHVlc1xuICAgICAgaWYgKGtleVNlcGFyYXRvcikge1xuICAgICAgICBjb25zdCByZXNUeXBlSXNBcnJheSA9IEFycmF5LmlzQXJyYXkocmVzRm9yT2JqSG5kbCk7XG4gICAgICAgIGNvbnN0IGNvcHkgPSByZXNUeXBlSXNBcnJheSA/IFtdIDoge307IC8vIGFwcGx5IGNoaWxkIHRyYW5zbGF0aW9uIG9uIGEgY29weVxuXG4gICAgICAgIGNvbnN0IG5ld0tleVRvVXNlID0gcmVzVHlwZUlzQXJyYXkgPyByZXNFeGFjdFVzZWRLZXkgOiByZXNVc2VkS2V5O1xuICAgICAgICBmb3IgKGNvbnN0IG0gaW4gcmVzRm9yT2JqSG5kbCkge1xuICAgICAgICAgIGlmIChPYmplY3QucHJvdG90eXBlLmhhc093blByb3BlcnR5LmNhbGwocmVzRm9yT2JqSG5kbCwgbSkpIHtcbiAgICAgICAgICAgIGNvbnN0IGRlZXBLZXkgPSBgJHtuZXdLZXlUb1VzZX0ke2tleVNlcGFyYXRvcn0ke219YDtcbiAgICAgICAgICAgIGlmIChoYXNEZWZhdWx0VmFsdWUgJiYgIXJlcykge1xuICAgICAgICAgICAgICBjb3B5W21dID0gdGhpcy50cmFuc2xhdGUoZGVlcEtleSwge1xuICAgICAgICAgICAgICAgIC4uLm9wdCxcbiAgICAgICAgICAgICAgICBkZWZhdWx0VmFsdWU6IHNob3VsZEhhbmRsZUFzT2JqZWN0KGRlZmF1bHRWYWx1ZSkgPyBkZWZhdWx0VmFsdWVbbV0gOiB1bmRlZmluZWQsXG4gICAgICAgICAgICAgICAgLi4ueyBqb2luQXJyYXlzOiBmYWxzZSwgbnM6IG5hbWVzcGFjZXMgfSxcbiAgICAgICAgICAgICAgfSk7XG4gICAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgICBjb3B5W21dID0gdGhpcy50cmFuc2xhdGUoZGVlcEtleSwge1xuICAgICAgICAgICAgICAgIC4uLm9wdCxcbiAgICAgICAgICAgICAgICAuLi57IGpvaW5BcnJheXM6IGZhbHNlLCBuczogbmFtZXNwYWNlcyB9LFxuICAgICAgICAgICAgICB9KTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGlmIChjb3B5W21dID09PSBkZWVwS2V5KSBjb3B5W21dID0gcmVzRm9yT2JqSG5kbFttXTsgLy8gaWYgbm90aGluZyBmb3VuZCB1c2Ugb3JpZ2luYWwgdmFsdWUgYXMgZmFsbGJhY2tcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgICAgcmVzID0gY29weTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKGhhbmRsZUFzT2JqZWN0SW5JMThuRm9ybWF0ICYmIGlzU3RyaW5nKGpvaW5BcnJheXMpICYmIEFycmF5LmlzQXJyYXkocmVzKSkge1xuICAgICAgLy8gYXJyYXkgc3BlY2lhbCB0cmVhdG1lbnRcbiAgICAgIHJlcyA9IHJlcy5qb2luKGpvaW5BcnJheXMpO1xuICAgICAgaWYgKHJlcykgcmVzID0gdGhpcy5leHRlbmRUcmFuc2xhdGlvbihyZXMsIGtleXMsIG9wdCwgcmVzb2x2ZWQsIGxhc3RLZXkpO1xuICAgIH0gZWxzZSB7XG4gICAgICAvLyBzdHJpbmcsIGVtcHR5IG9yIG51bGwgKG9yIGFuIG9iamVjdCB0aGF0IGlzIG5vdCByZXR1cm5lZClcbiAgICAgIGxldCB1c2VkRGVmYXVsdCA9IGZhbHNlO1xuICAgICAgbGV0IHVzZWRLZXkgPSBmYWxzZTtcbiAgICAgIGlmIChvYmplY3ROb3RSZXR1cm5lZCkgcmVzID0gdW5kZWZpbmVkO1xuXG4gICAgICAvLyBmYWxsYmFjayB2YWx1ZSAoZm9yIGFuIG9iamVjdCBoaXQsIG5vdCBhbiBvYmplY3QgZGVmYXVsdCB2YWx1ZSBlaXRoZXIpXG4gICAgICBpZiAoXG4gICAgICAgICF0aGlzLmlzVmFsaWRMb29rdXAocmVzKSAmJlxuICAgICAgICBoYXNEZWZhdWx0VmFsdWUgJiZcbiAgICAgICAgIShvYmplY3ROb3RSZXR1cm5lZCAmJiBzaG91bGRIYW5kbGVBc09iamVjdChkZWZhdWx0VmFsdWUpKVxuICAgICAgKSB7XG4gICAgICAgIHVzZWREZWZhdWx0ID0gdHJ1ZTtcbiAgICAgICAgcmVzID0gZGVmYXVsdFZhbHVlO1xuICAgICAgfVxuICAgICAgLy8gYW4gZXhwbGljaXQgJycgZGVmYXVsdCBmcm9tIGNvZGUgY291bnRzOiBvbmx5IGVtcHR5IHRyYW5zbGF0aW9ucyBmYWxsIGJhY2sgKHJldHVybkVtcHR5U3RyaW5nKVxuICAgICAgaWYgKCF0aGlzLmlzVmFsaWRMb29rdXAocmVzKSAmJiAhKHVzZWREZWZhdWx0ICYmIHJlcyA9PT0gJycpKSB7XG4gICAgICAgIHVzZWRLZXkgPSB0cnVlO1xuICAgICAgICByZXMgPSBrZXk7XG4gICAgICB9XG5cbiAgICAgIGNvbnN0IG1pc3NpbmdLZXlOb1ZhbHVlRmFsbGJhY2tUb0tleSA9XG4gICAgICAgIG9wdC5taXNzaW5nS2V5Tm9WYWx1ZUZhbGxiYWNrVG9LZXkgfHwgdGhpcy5vcHRpb25zLm1pc3NpbmdLZXlOb1ZhbHVlRmFsbGJhY2tUb0tleTtcbiAgICAgIGNvbnN0IHJlc0Zvck1pc3NpbmcgPSBtaXNzaW5nS2V5Tm9WYWx1ZUZhbGxiYWNrVG9LZXkgJiYgdXNlZEtleSA/IHVuZGVmaW5lZCA6IHJlcztcblxuICAgICAgLy8gc2F2ZSBtaXNzaW5nXG4gICAgICBjb25zdCB1cGRhdGVNaXNzaW5nID0gaGFzRGVmYXVsdFZhbHVlICYmIGRlZmF1bHRWYWx1ZSAhPT0gcmVzICYmIHRoaXMub3B0aW9ucy51cGRhdGVNaXNzaW5nO1xuICAgICAgaWYgKCFvYmplY3ROb3RSZXR1cm5lZCAmJiAodXNlZEtleSB8fCB1c2VkRGVmYXVsdCB8fCB1cGRhdGVNaXNzaW5nKSkge1xuICAgICAgICB0aGlzLmxvZ2dlci5sb2coXG4gICAgICAgICAgdXBkYXRlTWlzc2luZyA/ICd1cGRhdGVLZXknIDogJ21pc3NpbmdLZXknLFxuICAgICAgICAgIGxuZyxcbiAgICAgICAgICBuYW1lc3BhY2UsXG4gICAgICAgICAgbmVlZHNQbHVyYWxIYW5kbGluZyAmJiAhdXBkYXRlTWlzc2luZ1xuICAgICAgICAgICAgPyBgJHtrZXl9JHt0aGlzLnBsdXJhbFJlc29sdmVyLmdldFN1ZmZpeChsbmcsIG9wdC5jb3VudCwgb3B0KX1gXG4gICAgICAgICAgICA6IGtleSxcbiAgICAgICAgICB1cGRhdGVNaXNzaW5nID8gZGVmYXVsdFZhbHVlIDogcmVzLFxuICAgICAgICApO1xuICAgICAgICAvLyBUaGUgc2Vjb25kIGxvb2t1cCBvbmx5IGZlZWRzIGEgZGVidWctb25seSB3YXJuaW5nOiBza2lwIGl0IHdpdGhvdXQgZGVidWcuXG4gICAgICAgIGlmIChrZXlTZXBhcmF0b3IgJiYgdGhpcy5sb2dnZXIuZGVidWcpIHtcbiAgICAgICAgICBjb25zdCBmayA9IHRoaXMucmVzb2x2ZShrZXksIHsgLi4ub3B0LCBrZXlTZXBhcmF0b3I6IGZhbHNlIH0pO1xuICAgICAgICAgIGlmIChmayAmJiBmay5yZXMpXG4gICAgICAgICAgICB0aGlzLmxvZ2dlci53YXJuKFxuICAgICAgICAgICAgICAnU2VlbXMgdGhlIGxvYWRlZCB0cmFuc2xhdGlvbnMgd2VyZSBpbiBmbGF0IEpTT04gZm9ybWF0IGluc3RlYWQgb2YgbmVzdGVkLiBFaXRoZXIgc2V0IGtleVNlcGFyYXRvcjogZmFsc2Ugb24gaW5pdCBvciBtYWtlIHN1cmUgeW91ciB0cmFuc2xhdGlvbnMgYXJlIHB1Ymxpc2hlZCBpbiBuZXN0ZWQgZm9ybWF0LicsXG4gICAgICAgICAgICApO1xuICAgICAgICB9XG5cbiAgICAgICAgbGV0IGxuZ3MgPSBbXTtcbiAgICAgICAgY29uc3QgZmFsbGJhY2tMbmdzID0gdGhpcy5sYW5ndWFnZVV0aWxzLmdldEZhbGxiYWNrQ29kZXMoXG4gICAgICAgICAgdGhpcy5vcHRpb25zLmZhbGxiYWNrTG5nLFxuICAgICAgICAgIG9wdC5sbmcgfHwgdGhpcy5sYW5ndWFnZSxcbiAgICAgICAgKTtcbiAgICAgICAgaWYgKHRoaXMub3B0aW9ucy5zYXZlTWlzc2luZ1RvID09PSAnZmFsbGJhY2snICYmIGZhbGxiYWNrTG5ncyAmJiBmYWxsYmFja0xuZ3NbMF0pIHtcbiAgICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IGZhbGxiYWNrTG5ncy5sZW5ndGg7IGkrKykge1xuICAgICAgICAgICAgbG5ncy5wdXNoKGZhbGxiYWNrTG5nc1tpXSk7XG4gICAgICAgICAgfVxuICAgICAgICB9IGVsc2UgaWYgKHRoaXMub3B0aW9ucy5zYXZlTWlzc2luZ1RvID09PSAnYWxsJykge1xuICAgICAgICAgIGxuZ3MgPSB0aGlzLmxhbmd1YWdlVXRpbHMudG9SZXNvbHZlSGllcmFyY2h5KG9wdC5sbmcgfHwgdGhpcy5sYW5ndWFnZSk7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgbG5ncy5wdXNoKG9wdC5sbmcgfHwgdGhpcy5sYW5ndWFnZSk7XG4gICAgICAgIH1cblxuICAgICAgICBjb25zdCBzZW5kID0gKGwsIGssIHNwZWNpZmljRGVmYXVsdFZhbHVlKSA9PiB7XG4gICAgICAgICAgY29uc3QgZGVmYXVsdEZvck1pc3NpbmcgPVxuICAgICAgICAgICAgaGFzRGVmYXVsdFZhbHVlICYmIHNwZWNpZmljRGVmYXVsdFZhbHVlICE9PSByZXMgPyBzcGVjaWZpY0RlZmF1bHRWYWx1ZSA6IHJlc0Zvck1pc3Npbmc7XG4gICAgICAgICAgaWYgKHRoaXMub3B0aW9ucy5taXNzaW5nS2V5SGFuZGxlcikge1xuICAgICAgICAgICAgdGhpcy5vcHRpb25zLm1pc3NpbmdLZXlIYW5kbGVyKGwsIG5hbWVzcGFjZSwgaywgZGVmYXVsdEZvck1pc3NpbmcsIHVwZGF0ZU1pc3NpbmcsIG9wdCk7XG4gICAgICAgICAgfSBlbHNlIGlmICh0aGlzLmJhY2tlbmRDb25uZWN0b3I/LnNhdmVNaXNzaW5nKSB7XG4gICAgICAgICAgICB0aGlzLmJhY2tlbmRDb25uZWN0b3Iuc2F2ZU1pc3NpbmcoXG4gICAgICAgICAgICAgIGwsXG4gICAgICAgICAgICAgIG5hbWVzcGFjZSxcbiAgICAgICAgICAgICAgayxcbiAgICAgICAgICAgICAgZGVmYXVsdEZvck1pc3NpbmcsXG4gICAgICAgICAgICAgIHVwZGF0ZU1pc3NpbmcsXG4gICAgICAgICAgICAgIG9wdCxcbiAgICAgICAgICAgICAgdW5kZWZpbmVkLFxuICAgICAgICAgICAgICB0aGlzLnV0aWxzPy5oYXNMb2FkZWROYW1lc3BhY2UsXG4gICAgICAgICAgICApO1xuICAgICAgICAgIH1cbiAgICAgICAgICB0aGlzLmVtaXQoJ21pc3NpbmdLZXknLCBsLCBuYW1lc3BhY2UsIGssIHJlcyk7XG4gICAgICAgIH07XG5cbiAgICAgICAgaWYgKHRoaXMub3B0aW9ucy5zYXZlTWlzc2luZykge1xuICAgICAgICAgIGlmICh0aGlzLm9wdGlvbnMuc2F2ZU1pc3NpbmdQbHVyYWxzICYmIG5lZWRzUGx1cmFsSGFuZGxpbmcpIHtcbiAgICAgICAgICAgIGxuZ3MuZm9yRWFjaCgobGFuZ3VhZ2UpID0+IHtcbiAgICAgICAgICAgICAgY29uc3Qgc3VmZml4ZXMgPSB0aGlzLnBsdXJhbFJlc29sdmVyLmdldFN1ZmZpeGVzKGxhbmd1YWdlLCBvcHQpO1xuICAgICAgICAgICAgICBjb25zdCB6ZXJvRGVmYXVsdFZhbHVlID0gb3B0W2BkZWZhdWx0VmFsdWUke3NlcH16ZXJvYF07XG5cbiAgICAgICAgICAgICAgaWYgKFxuICAgICAgICAgICAgICAgIG5lZWRzWmVyb1N1ZmZpeExvb2t1cCAmJlxuICAgICAgICAgICAgICAgIHplcm9EZWZhdWx0VmFsdWUgIT09IHVuZGVmaW5lZCAmJlxuICAgICAgICAgICAgICAgIHplcm9EZWZhdWx0VmFsdWUgIT09IG51bGwgJiZcbiAgICAgICAgICAgICAgICAhc3VmZml4ZXMuaW5jbHVkZXMoYCR7c2VwfXplcm9gKVxuICAgICAgICAgICAgICApIHtcbiAgICAgICAgICAgICAgICBzdWZmaXhlcy5wdXNoKGAke3NlcH16ZXJvYCk7XG4gICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgLy8gYSBmb3JtIHdpdGhvdXQgaXRzIG93biBkZWZhdWx0OiB0aGUgZm9ybSBmb3IgdGhlIGNvdW50IGdldHMgd2hhdCB0KCkgcmVzb2x2ZWRcbiAgICAgICAgICAgICAgLy8gZm9yIGl0LCB0aGUgb3RoZXJzIHRoZSBwbGFpbiBvciBcIm90aGVyXCIgZGVmYXVsdCAodGhlIHplcm8gZGVmYXVsdCBzdGF5cyBpbiBfemVybylcbiAgICAgICAgICAgICAgc3VmZml4ZXMuZm9yRWFjaCgoc3VmZml4KSA9PiB7XG4gICAgICAgICAgICAgICAgc2VuZChcbiAgICAgICAgICAgICAgICAgIFtsYW5ndWFnZV0sXG4gICAgICAgICAgICAgICAgICBrZXkgKyBzdWZmaXgsXG4gICAgICAgICAgICAgICAgICBvcHRbYGRlZmF1bHRWYWx1ZSR7c3VmZml4fWBdID8/XG4gICAgICAgICAgICAgICAgICAgIChzdWZmaXggPT09IGRlZmF1bHRWYWx1ZVN1ZmZpeCA/IGNvdW50RGVmYXVsdFZhbHVlIDogb3RoZXJEZWZhdWx0VmFsdWUpID8/XG4gICAgICAgICAgICAgICAgICAgIGRlZmF1bHRWYWx1ZSxcbiAgICAgICAgICAgICAgICApO1xuICAgICAgICAgICAgICB9KTtcbiAgICAgICAgICAgIH0pO1xuICAgICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICBzZW5kKGxuZ3MsIGtleSwgZGVmYXVsdFZhbHVlKTtcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgLy8gZXh0ZW5kXG4gICAgICByZXMgPSB0aGlzLmV4dGVuZFRyYW5zbGF0aW9uKHJlcywga2V5cywgb3B0LCByZXNvbHZlZCwgbGFzdEtleSk7XG5cbiAgICAgIC8vIGFwcGVuZCBuYW1lc3BhY2UgaWYgc3RpbGwga2V5XG4gICAgICBpZiAodXNlZEtleSAmJiByZXMgPT09IGtleSAmJiB0aGlzLm9wdGlvbnMuYXBwZW5kTmFtZXNwYWNlVG9NaXNzaW5nS2V5KSB7XG4gICAgICAgIHJlcyA9IGAke25hbWVzcGFjZX0ke25zU2VwYXJhdG9yfSR7a2V5fWA7XG4gICAgICB9XG5cbiAgICAgIC8vIHBhcnNlTWlzc2luZ0tleUhhbmRsZXJcbiAgICAgIGlmICgodXNlZEtleSB8fCB1c2VkRGVmYXVsdCkgJiYgdGhpcy5vcHRpb25zLnBhcnNlTWlzc2luZ0tleUhhbmRsZXIpIHtcbiAgICAgICAgcmVzID0gdGhpcy5vcHRpb25zLnBhcnNlTWlzc2luZ0tleUhhbmRsZXIoXG4gICAgICAgICAgdGhpcy5vcHRpb25zLmFwcGVuZE5hbWVzcGFjZVRvTWlzc2luZ0tleSA/IGAke25hbWVzcGFjZX0ke25zU2VwYXJhdG9yfSR7a2V5fWAgOiBrZXksXG4gICAgICAgICAgdXNlZERlZmF1bHQgPyByZXMgOiB1bmRlZmluZWQsXG4gICAgICAgICAgb3B0LFxuICAgICAgICApO1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIHJldHVyblxuICAgIGlmIChyZXR1cm5EZXRhaWxzKSB7XG4gICAgICByZXNvbHZlZC5yZXMgPSByZXM7XG4gICAgICByZXNvbHZlZC51c2VkUGFyYW1zID0gdGhpcy5nZXRVc2VkUGFyYW1zRGV0YWlscyhvcHQpO1xuICAgICAgcmV0dXJuIHJlc29sdmVkO1xuICAgIH1cbiAgICByZXR1cm4gcmVzO1xuICB9XG5cbiAgZXh0ZW5kVHJhbnNsYXRpb24ocmVzLCBrZXksIG9wdCwgcmVzb2x2ZWQsIGxhc3RLZXkpIHtcbiAgICBpZiAodGhpcy5pMThuRm9ybWF0Py5wYXJzZSkge1xuICAgICAgcmVzID0gdGhpcy5pMThuRm9ybWF0LnBhcnNlKFxuICAgICAgICByZXMsXG4gICAgICAgIHsgLi4udGhpcy5vcHRpb25zLmludGVycG9sYXRpb24uZGVmYXVsdFZhcmlhYmxlcywgLi4ub3B0IH0sXG4gICAgICAgIG9wdC5sbmcgfHwgdGhpcy5sYW5ndWFnZSB8fCByZXNvbHZlZC51c2VkTG5nLFxuICAgICAgICByZXNvbHZlZC51c2VkTlMsXG4gICAgICAgIHJlc29sdmVkLnVzZWRLZXksXG4gICAgICAgIHsgcmVzb2x2ZWQgfSxcbiAgICAgICk7XG4gICAgfSBlbHNlIGlmICghb3B0LnNraXBJbnRlcnBvbGF0aW9uKSB7XG4gICAgICAvLyBpMThuZXh0LnBhcnNpbmdcbiAgICAgIC8vIFBlci1jYWxsIGludGVycG9sYXRpb24gb3B0aW9ucyBhcmUgc2V0IG9uIHRoZSBpbnRlcnBvbGF0b3IgdGhpcyBpbnN0YW5jZSBzaGFyZXMgd2l0aCBpdHNcbiAgICAgIC8vIGNsb25lcyBmb3IgdGhpcyBjYWxsIG9ubHk6IHdoYXRldmVyIHdheSB0aGUgY2FsbCBlbmRzIChhIHRocm93IGluY2x1ZGVkKSwgaXQgZ2V0cyBiYWNrXG4gICAgICAvLyB0aGUgc2V0dGluZ3MgaXQgaGFkIGJlZm9yZSwgc28gYSBuZXN0ZWQgdCgpIHdpdGggb3B0aW9ucyBvZiBpdHMgb3duIGhhbmRzIGJhY2sgdGhlXG4gICAgICAvLyBvcHRpb25zIG9mIHRoZSBjYWxsIGFyb3VuZCBpdCwgbm90IHRoZSBpbnN0YW5jZSdzLlxuICAgICAgY29uc3QgcHJldmlvdXMgPSBvcHQuaW50ZXJwb2xhdGlvbiA/IHsgLi4udGhpcy5pbnRlcnBvbGF0b3IgfSA6IHVuZGVmaW5lZDtcbiAgICAgIHRyeSB7XG4gICAgICAgIC8vIGluc2lkZSB0aGUgdHJ5OiBvcHRpb25zIHRoYXQgbWFrZSBpbml0KCkgdGhyb3cgaGFsZndheSBhcmUgcm9sbGVkIGJhY2sgdG9vXG4gICAgICAgIGlmIChwcmV2aW91cylcbiAgICAgICAgICB0aGlzLmludGVycG9sYXRvci5pbml0KHtcbiAgICAgICAgICAgIC4uLm9wdCxcbiAgICAgICAgICAgIC4uLnsgaW50ZXJwb2xhdGlvbjogeyAuLi50aGlzLm9wdGlvbnMuaW50ZXJwb2xhdGlvbiwgLi4ub3B0LmludGVycG9sYXRpb24gfSB9LFxuICAgICAgICAgIH0pO1xuICAgICAgICBjb25zdCBza2lwT25WYXJpYWJsZXMgPVxuICAgICAgICAgIGlzU3RyaW5nKHJlcykgJiZcbiAgICAgICAgICAob3B0Py5pbnRlcnBvbGF0aW9uPy5za2lwT25WYXJpYWJsZXMgIT09IHVuZGVmaW5lZFxuICAgICAgICAgICAgPyBvcHQuaW50ZXJwb2xhdGlvbi5za2lwT25WYXJpYWJsZXNcbiAgICAgICAgICAgIDogdGhpcy5vcHRpb25zLmludGVycG9sYXRpb24uc2tpcE9uVmFyaWFibGVzKTtcbiAgICAgICAgbGV0IG5lc3RCZWY7XG4gICAgICAgIGlmIChza2lwT25WYXJpYWJsZXMpIHtcbiAgICAgICAgICBjb25zdCBuYiA9IHJlcy5pbmNsdWRlcyh0aGlzLmludGVycG9sYXRvci5uZXN0aW5nUHJlZml4VGV4dClcbiAgICAgICAgICAgID8gcmVzLm1hdGNoKHRoaXMuaW50ZXJwb2xhdG9yLm5lc3RpbmdSZWdleHApXG4gICAgICAgICAgICA6IG51bGw7XG4gICAgICAgICAgLy8gaGFzIG5lc3RpbmcgYWZ0YmVmb3JlZXIgaW50ZXJwb2xhdGlvblxuICAgICAgICAgIG5lc3RCZWYgPSBuYiAmJiBuYi5sZW5ndGg7XG4gICAgICAgIH1cblxuICAgICAgICAvLyBpbnRlcnBvbGF0ZVxuICAgICAgICBsZXQgZGF0YSA9IG9wdC5yZXBsYWNlICYmICFpc1N0cmluZyhvcHQucmVwbGFjZSkgPyBvcHQucmVwbGFjZSA6IG9wdDtcbiAgICAgICAgaWYgKHRoaXMub3B0aW9ucy5pbnRlcnBvbGF0aW9uLmRlZmF1bHRWYXJpYWJsZXMpXG4gICAgICAgICAgZGF0YSA9IHsgLi4udGhpcy5vcHRpb25zLmludGVycG9sYXRpb24uZGVmYXVsdFZhcmlhYmxlcywgLi4uZGF0YSB9O1xuICAgICAgICByZXMgPSB0aGlzLmludGVycG9sYXRvci5pbnRlcnBvbGF0ZShcbiAgICAgICAgICByZXMsXG4gICAgICAgICAgZGF0YSxcbiAgICAgICAgICBvcHQubG5nIHx8IHRoaXMubGFuZ3VhZ2UgfHwgcmVzb2x2ZWQudXNlZExuZyxcbiAgICAgICAgICBvcHQsXG4gICAgICAgICk7XG5cbiAgICAgICAgLy8gbmVzdGluZ1xuICAgICAgICBpZiAoc2tpcE9uVmFyaWFibGVzKSB7XG4gICAgICAgICAgY29uc3QgbmEgPSByZXMuaW5jbHVkZXModGhpcy5pbnRlcnBvbGF0b3IubmVzdGluZ1ByZWZpeFRleHQpXG4gICAgICAgICAgICA/IHJlcy5tYXRjaCh0aGlzLmludGVycG9sYXRvci5uZXN0aW5nUmVnZXhwKVxuICAgICAgICAgICAgOiBudWxsO1xuICAgICAgICAgIC8vIGhhcyBuZXN0aW5nIGFmdGVyIGludGVycG9sYXRpb25cbiAgICAgICAgICBjb25zdCBuZXN0QWZ0ID0gbmEgJiYgbmEubGVuZ3RoO1xuICAgICAgICAgIGlmIChuZXN0QmVmIDwgbmVzdEFmdCkgb3B0Lm5lc3QgPSBmYWxzZTtcbiAgICAgICAgfVxuICAgICAgICBpZiAoIW9wdC5sbmcgJiYgcmVzb2x2ZWQgJiYgcmVzb2x2ZWQucmVzKSBvcHQubG5nID0gdGhpcy5sYW5ndWFnZSB8fCByZXNvbHZlZC51c2VkTG5nO1xuICAgICAgICBpZiAob3B0Lm5lc3QgIT09IGZhbHNlKVxuICAgICAgICAgIHJlcyA9IHRoaXMuaW50ZXJwb2xhdG9yLm5lc3QoXG4gICAgICAgICAgICByZXMsXG4gICAgICAgICAgICAoLi4uYXJncykgPT4ge1xuICAgICAgICAgICAgICBpZiAobGFzdEtleT8uWzBdID09PSBhcmdzWzBdICYmICFvcHQuY29udGV4dCkge1xuICAgICAgICAgICAgICAgIHRoaXMubG9nZ2VyLndhcm4oXG4gICAgICAgICAgICAgICAgICBgSXQgc2VlbXMgeW91IGFyZSBuZXN0aW5nIHJlY3Vyc2l2ZWx5IGtleTogJHthcmdzWzBdfSBpbiBrZXk6ICR7a2V5WzBdfWAsXG4gICAgICAgICAgICAgICAgKTtcbiAgICAgICAgICAgICAgICByZXR1cm4gbnVsbDtcbiAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICByZXR1cm4gdGhpcy50cmFuc2xhdGUoLi4uYXJncywga2V5KTtcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgICBvcHQsXG4gICAgICAgICAgKTtcbiAgICAgIH0gZmluYWxseSB7XG4gICAgICAgIGlmIChwcmV2aW91cykgT2JqZWN0LmFzc2lnbih0aGlzLmludGVycG9sYXRvciwgcHJldmlvdXMpO1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIHBvc3QgcHJvY2Vzc1xuICAgIGNvbnN0IHBvc3RQcm9jZXNzID0gb3B0LnBvc3RQcm9jZXNzIHx8IHRoaXMub3B0aW9ucy5wb3N0UHJvY2VzcztcbiAgICBjb25zdCBwb3N0UHJvY2Vzc29yTmFtZXMgPSBpc1N0cmluZyhwb3N0UHJvY2VzcykgPyBbcG9zdFByb2Nlc3NdIDogcG9zdFByb2Nlc3M7XG5cbiAgICBpZiAocmVzICE9IG51bGwgJiYgcG9zdFByb2Nlc3Nvck5hbWVzPy5sZW5ndGggJiYgb3B0LmFwcGx5UG9zdFByb2Nlc3NvciAhPT0gZmFsc2UpIHtcbiAgICAgIGNvbnN0IHBwT3B0aW9ucyA9IHRoaXMub3B0aW9ucz8ucG9zdFByb2Nlc3NQYXNzUmVzb2x2ZWRcbiAgICAgICAgPyB7IGkxOG5SZXNvbHZlZDogeyAuLi5yZXNvbHZlZCwgdXNlZFBhcmFtczogdGhpcy5nZXRVc2VkUGFyYW1zRGV0YWlscyhvcHQpIH0sIC4uLm9wdCB9XG4gICAgICAgIDogb3B0O1xuICAgICAgLy8gdGhlIHBvc3QtcHJvY2Vzc29ycyByZWdpc3RlcmVkIHdpdGggdXNlKCkgb24gdGhpcyBpbnN0YW5jZSAob3IgdGhlIHBhcmVudCBvZiBhIGNsb25lKVxuICAgICAgcG9zdFByb2Nlc3Nvck5hbWVzLmZvckVhY2goKG5hbWUpID0+IHtcbiAgICAgICAgY29uc3QgcHJvY2Vzc29yID0gdGhpcy5wb3N0UHJvY2Vzc29ycz8uW25hbWVdO1xuICAgICAgICBpZiAoIXByb2Nlc3Nvcikge1xuICAgICAgICAgIHRoaXMubG9nZ2VyLm9uY2UoXG4gICAgICAgICAgICBgcG9zdFByb2Nlc3M6JHtuYW1lfWAsXG4gICAgICAgICAgICAnd2FybicsXG4gICAgICAgICAgICBgcG9zdFByb2Nlc3M6ICcke25hbWV9JyBpcyBub3QgcmVnaXN0ZXJlZCBvbiB0aGlzIGkxOG5leHQgaW5zdGFuY2U7IGNhbGwgdXNlKCkgd2l0aCBpdCBvbiB0aGlzIGluc3RhbmNlYCxcbiAgICAgICAgICApO1xuICAgICAgICAgIHJldHVybjtcbiAgICAgICAgfVxuICAgICAgICByZXMgPSBwcm9jZXNzb3IucHJvY2VzcyhyZXMsIGtleSwgcHBPcHRpb25zLCB0aGlzKSA/PyByZXM7XG4gICAgICB9KTtcbiAgICB9XG5cbiAgICByZXR1cm4gcmVzO1xuICB9XG5cbiAgcmVzb2x2ZShrZXlzLCBvcHQgPSB7fSkge1xuICAgIGxldCBmb3VuZDtcbiAgICBsZXQgdXNlZEtleTsgLy8gcGxhaW4ga2V5XG4gICAgbGV0IGV4YWN0VXNlZEtleTsgLy8ga2V5IHdpdGggY29udGV4dCAvIHBsdXJhbFxuICAgIGxldCB1c2VkTG5nO1xuICAgIGxldCB1c2VkTlM7XG5cbiAgICBpZiAoaXNTdHJpbmcoa2V5cykpIGtleXMgPSBba2V5c107XG4gICAgaWYgKEFycmF5LmlzQXJyYXkoa2V5cykpXG4gICAgICBrZXlzID0ga2V5cy5tYXAoKGspID0+XG4gICAgICAgIHR5cGVvZiBrID09PSAnZnVuY3Rpb24nID8ga2V5c0Zyb21TZWxlY3RvcihrLCB7IC4uLnRoaXMub3B0aW9ucywgLi4ub3B0IH0pIDogayxcbiAgICAgICk7XG5cbiAgICAvLyBmb3JFYWNoIHBvc3NpYmxlIGtleVxuICAgIGtleXMuZm9yRWFjaCgoaykgPT4ge1xuICAgICAgaWYgKHRoaXMuaXNWYWxpZExvb2t1cChmb3VuZCkpIHJldHVybjtcbiAgICAgIGNvbnN0IGV4dHJhY3RlZCA9IHRoaXMuZXh0cmFjdEZyb21LZXkoaywgb3B0KTtcbiAgICAgIGNvbnN0IGtleSA9IGV4dHJhY3RlZC5rZXk7XG4gICAgICB1c2VkS2V5ID0ga2V5O1xuICAgICAgbGV0IG5hbWVzcGFjZXMgPSBleHRyYWN0ZWQubmFtZXNwYWNlcztcbiAgICAgIGlmICh0aGlzLm9wdGlvbnMuZmFsbGJhY2tOUykgbmFtZXNwYWNlcyA9IG5hbWVzcGFjZXMuY29uY2F0KHRoaXMub3B0aW9ucy5mYWxsYmFja05TKTtcblxuICAgICAgY29uc3QgbmVlZHNQbHVyYWxIYW5kbGluZyA9IG9wdC5jb3VudCAhPT0gdW5kZWZpbmVkICYmICFpc1N0cmluZyhvcHQuY291bnQpO1xuICAgICAgY29uc3QgbmVlZHNaZXJvU3VmZml4TG9va3VwID0gbmVlZHNQbHVyYWxIYW5kbGluZyAmJiAhb3B0Lm9yZGluYWwgJiYgaXNaZXJvQ291bnQob3B0LmNvdW50KTtcbiAgICAgIGNvbnN0IG5lZWRzQ29udGV4dEhhbmRsaW5nID1cbiAgICAgICAgb3B0LmNvbnRleHQgIT09IHVuZGVmaW5lZCAmJlxuICAgICAgICAoaXNTdHJpbmcob3B0LmNvbnRleHQpIHx8IHR5cGVvZiBvcHQuY29udGV4dCA9PT0gJ251bWJlcicpICYmXG4gICAgICAgIG9wdC5jb250ZXh0ICE9PSAnJztcblxuICAgICAgY29uc3QgY29kZXMgPSBvcHQubG5nc1xuICAgICAgICA/IG9wdC5sbmdzXG4gICAgICAgIDogdGhpcy5sYW5ndWFnZVV0aWxzLnRvUmVzb2x2ZUhpZXJhcmNoeShvcHQubG5nIHx8IHRoaXMubGFuZ3VhZ2UsIG9wdC5mYWxsYmFja0xuZyk7XG5cbiAgICAgIG5hbWVzcGFjZXMuZm9yRWFjaCgobnMpID0+IHtcbiAgICAgICAgaWYgKHRoaXMuaXNWYWxpZExvb2t1cChmb3VuZCkpIHJldHVybjtcbiAgICAgICAgdXNlZE5TID0gbnM7XG5cbiAgICAgICAgaWYgKFxuICAgICAgICAgICF0aGlzLmNoZWNrZWRMb2FkZWRGb3JbYCR7Y29kZXNbMF19LSR7bnN9YF0gJiZcbiAgICAgICAgICB0aGlzLnV0aWxzPy5oYXNMb2FkZWROYW1lc3BhY2UgJiZcbiAgICAgICAgICAhdGhpcy51dGlscz8uaGFzTG9hZGVkTmFtZXNwYWNlKHVzZWROUylcbiAgICAgICAgKSB7XG4gICAgICAgICAgdGhpcy5jaGVja2VkTG9hZGVkRm9yW2Ake2NvZGVzWzBdfS0ke25zfWBdID0gdHJ1ZTtcbiAgICAgICAgICB0aGlzLmxvZ2dlci53YXJuKFxuICAgICAgICAgICAgYGtleSBcIiR7dXNlZEtleX1cIiBmb3IgbGFuZ3VhZ2VzIFwiJHtjb2Rlcy5qb2luKFxuICAgICAgICAgICAgICAnLCAnLFxuICAgICAgICAgICAgKX1cIiB3b24ndCBnZXQgcmVzb2x2ZWQgYXMgbmFtZXNwYWNlIFwiJHt1c2VkTlN9XCIgd2FzIG5vdCB5ZXQgbG9hZGVkYCxcbiAgICAgICAgICAgICdUaGlzIG1lYW5zIHNvbWV0aGluZyBJUyBXUk9ORyBpbiB5b3VyIHNldHVwLiBZb3UgYWNjZXNzIHRoZSB0IGZ1bmN0aW9uIGJlZm9yZSBpMThuZXh0LmluaXQgLyBpMThuZXh0LmxvYWROYW1lc3BhY2UgLyBpMThuZXh0LmNoYW5nZUxhbmd1YWdlIHdhcyBkb25lLiBXYWl0IGZvciB0aGUgY2FsbGJhY2sgb3IgUHJvbWlzZSB0byByZXNvbHZlIGJlZm9yZSBhY2Nlc3NpbmcgaXQhISEnLFxuICAgICAgICAgICk7XG4gICAgICAgIH1cblxuICAgICAgICBjb2Rlcy5mb3JFYWNoKChjb2RlKSA9PiB7XG4gICAgICAgICAgaWYgKHRoaXMuaXNWYWxpZExvb2t1cChmb3VuZCkpIHJldHVybjtcbiAgICAgICAgICB1c2VkTG5nID0gY29kZTtcblxuICAgICAgICAgIGNvbnN0IGZpbmFsS2V5cyA9IFtrZXldO1xuXG4gICAgICAgICAgaWYgKHRoaXMuaTE4bkZvcm1hdD8uYWRkTG9va3VwS2V5cykge1xuICAgICAgICAgICAgdGhpcy5pMThuRm9ybWF0LmFkZExvb2t1cEtleXMoZmluYWxLZXlzLCBrZXksIGNvZGUsIG5zLCBvcHQpO1xuICAgICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICBsZXQgcGx1cmFsU3VmZml4O1xuICAgICAgICAgICAgaWYgKG5lZWRzUGx1cmFsSGFuZGxpbmcpXG4gICAgICAgICAgICAgIHBsdXJhbFN1ZmZpeCA9IHRoaXMucGx1cmFsUmVzb2x2ZXIuZ2V0U3VmZml4KGNvZGUsIG9wdC5jb3VudCwgb3B0KTtcbiAgICAgICAgICAgIGNvbnN0IHplcm9TdWZmaXggPSBgJHt0aGlzLm9wdGlvbnMucGx1cmFsU2VwYXJhdG9yfXplcm9gO1xuICAgICAgICAgICAgY29uc3Qgb3JkaW5hbFByZWZpeCA9IGAke3RoaXMub3B0aW9ucy5wbHVyYWxTZXBhcmF0b3J9b3JkaW5hbCR7dGhpcy5vcHRpb25zLnBsdXJhbFNlcGFyYXRvcn1gO1xuICAgICAgICAgICAgLy8gZ2V0IGtleSBmb3IgcGx1cmFsIGlmIG5lZWRlZFxuICAgICAgICAgICAgaWYgKG5lZWRzUGx1cmFsSGFuZGxpbmcpIHtcbiAgICAgICAgICAgICAgaWYgKG9wdC5vcmRpbmFsICYmIHBsdXJhbFN1ZmZpeC5zdGFydHNXaXRoKG9yZGluYWxQcmVmaXgpKSB7XG4gICAgICAgICAgICAgICAgZmluYWxLZXlzLnB1c2goXG4gICAgICAgICAgICAgICAgICBrZXkgKyBwbHVyYWxTdWZmaXgucmVwbGFjZShvcmRpbmFsUHJlZml4LCB0aGlzLm9wdGlvbnMucGx1cmFsU2VwYXJhdG9yKSxcbiAgICAgICAgICAgICAgICApO1xuICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgIGZpbmFsS2V5cy5wdXNoKGtleSArIHBsdXJhbFN1ZmZpeCk7XG4gICAgICAgICAgICAgIGlmIChuZWVkc1plcm9TdWZmaXhMb29rdXApIHtcbiAgICAgICAgICAgICAgICBmaW5hbEtleXMucHVzaChrZXkgKyB6ZXJvU3VmZml4KTtcbiAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgfVxuXG4gICAgICAgICAgICAvLyBnZXQga2V5IGZvciBjb250ZXh0IGlmIG5lZWRlZFxuICAgICAgICAgICAgaWYgKG5lZWRzQ29udGV4dEhhbmRsaW5nKSB7XG4gICAgICAgICAgICAgIGNvbnN0IGNvbnRleHRLZXkgPSBgJHtrZXl9JHt0aGlzLm9wdGlvbnMuY29udGV4dFNlcGFyYXRvciB8fCAnXyd9JHtvcHQuY29udGV4dH1gO1xuICAgICAgICAgICAgICBmaW5hbEtleXMucHVzaChjb250ZXh0S2V5KTtcblxuICAgICAgICAgICAgICAvLyBnZXQga2V5IGZvciBjb250ZXh0ICsgcGx1cmFsIGlmIG5lZWRlZFxuICAgICAgICAgICAgICBpZiAobmVlZHNQbHVyYWxIYW5kbGluZykge1xuICAgICAgICAgICAgICAgIGlmIChvcHQub3JkaW5hbCAmJiBwbHVyYWxTdWZmaXguc3RhcnRzV2l0aChvcmRpbmFsUHJlZml4KSkge1xuICAgICAgICAgICAgICAgICAgZmluYWxLZXlzLnB1c2goXG4gICAgICAgICAgICAgICAgICAgIGNvbnRleHRLZXkgKyBwbHVyYWxTdWZmaXgucmVwbGFjZShvcmRpbmFsUHJlZml4LCB0aGlzLm9wdGlvbnMucGx1cmFsU2VwYXJhdG9yKSxcbiAgICAgICAgICAgICAgICAgICk7XG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIGZpbmFsS2V5cy5wdXNoKGNvbnRleHRLZXkgKyBwbHVyYWxTdWZmaXgpO1xuICAgICAgICAgICAgICAgIGlmIChuZWVkc1plcm9TdWZmaXhMb29rdXApIHtcbiAgICAgICAgICAgICAgICAgIGZpbmFsS2V5cy5wdXNoKGNvbnRleHRLZXkgKyB6ZXJvU3VmZml4KTtcbiAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH1cblxuICAgICAgICAgICAgLy8gbGFzdCBpbiB0aGlzIGxhbmd1YWdlOiB0aGUgXCJvdGhlclwiIGZvcm0sIGFzIGluIENMRFIncyBsYXRlcmFsIGluaGVyaXRhbmNlIChhIG1pc3NpbmcgcGx1cmFsXG4gICAgICAgICAgICAvLyBjYXRlZ29yeSBmYWxscyBiYWNrIHRvIFwib3RoZXJcIiBiZWZvcmUgdGhlIHBhcmVudCBsb2NhbGUpLiBBZnRlciB0aGUgcGxhaW4ga2V5LCBzbyBga2V5YCArXG4gICAgICAgICAgICAvLyBga2V5X290aGVyYCBzdGlsbCByZXNvbHZlcyBga2V5YDsgYmVmb3JlIHRoZSBuZXh0IGZhbGxiYWNrIGxhbmd1YWdlLlxuICAgICAgICAgICAgaWYgKG5lZWRzUGx1cmFsSGFuZGxpbmcpIHtcbiAgICAgICAgICAgICAgY29uc3Qgb3RoZXJTdWZmaXggPSBgJHtvcHQub3JkaW5hbCA/IG9yZGluYWxQcmVmaXggOiB0aGlzLm9wdGlvbnMucGx1cmFsU2VwYXJhdG9yfW90aGVyYDtcbiAgICAgICAgICAgICAgaWYgKHBsdXJhbFN1ZmZpeCAhPT0gb3RoZXJTdWZmaXgpIHtcbiAgICAgICAgICAgICAgICBpZiAobmVlZHNDb250ZXh0SGFuZGxpbmcpIHtcbiAgICAgICAgICAgICAgICAgIGZpbmFsS2V5cy51bnNoaWZ0KFxuICAgICAgICAgICAgICAgICAgICBgJHtrZXl9JHt0aGlzLm9wdGlvbnMuY29udGV4dFNlcGFyYXRvciB8fCAnXyd9JHtvcHQuY29udGV4dH0ke290aGVyU3VmZml4fWAsXG4gICAgICAgICAgICAgICAgICApO1xuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICBmaW5hbEtleXMudW5zaGlmdChrZXkgKyBvdGhlclN1ZmZpeCk7XG4gICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH1cbiAgICAgICAgICB9XG5cbiAgICAgICAgICAvLyBpdGVyYXRlIG92ZXIgZmluYWxLZXlzIHN0YXJ0aW5nIHdpdGggbW9zdCBzcGVjaWZpYyBwbHVyYWxrZXkgKC0+IGNvbnRleHRrZXkgb25seSkgLT4gc2luZ3VsYXJrZXkgb25seVxuICAgICAgICAgIGxldCBwb3NzaWJsZUtleTtcbiAgICAgICAgICB3aGlsZSAoKHBvc3NpYmxlS2V5ID0gZmluYWxLZXlzLnBvcCgpKSkge1xuICAgICAgICAgICAgaWYgKCF0aGlzLmlzVmFsaWRMb29rdXAoZm91bmQpKSB7XG4gICAgICAgICAgICAgIGV4YWN0VXNlZEtleSA9IHBvc3NpYmxlS2V5O1xuICAgICAgICAgICAgICBmb3VuZCA9IHRoaXMuZ2V0UmVzb3VyY2UoY29kZSwgbnMsIHBvc3NpYmxlS2V5LCBvcHQpO1xuICAgICAgICAgICAgfVxuICAgICAgICAgIH1cbiAgICAgICAgfSk7XG4gICAgICB9KTtcbiAgICB9KTtcblxuICAgIHJldHVybiB7IHJlczogZm91bmQsIHVzZWRLZXksIGV4YWN0VXNlZEtleSwgdXNlZExuZywgdXNlZE5TIH07XG4gIH1cblxuICBpc1ZhbGlkTG9va3VwKHJlcykge1xuICAgIHJldHVybiAoXG4gICAgICByZXMgIT09IHVuZGVmaW5lZCAmJlxuICAgICAgISghdGhpcy5vcHRpb25zLnJldHVybk51bGwgJiYgcmVzID09PSBudWxsKSAmJlxuICAgICAgISghdGhpcy5vcHRpb25zLnJldHVybkVtcHR5U3RyaW5nICYmIHJlcyA9PT0gJycpXG4gICAgKTtcbiAgfVxuXG4gIGdldFJlc291cmNlKGNvZGUsIG5zLCBrZXksIG9wdGlvbnMgPSB7fSkge1xuICAgIGlmICh0aGlzLmkxOG5Gb3JtYXQ/LmdldFJlc291cmNlKSByZXR1cm4gdGhpcy5pMThuRm9ybWF0LmdldFJlc291cmNlKGNvZGUsIG5zLCBrZXksIG9wdGlvbnMpO1xuICAgIHJldHVybiB0aGlzLnJlc291cmNlU3RvcmUuZ2V0UmVzb3VyY2UoY29kZSwgbnMsIGtleSwgb3B0aW9ucyk7XG4gIH1cblxuICBnZXRVc2VkUGFyYW1zRGV0YWlscyhvcHRpb25zID0ge30pIHtcbiAgICAvLyB3ZSBuZWVkIHRvIHJlbWVtYmVyIHRvIGV4dGVuZCB0aGlzIGFycmF5IHdoZW5ldmVyIG5ldyBvcHRpb24gcHJvcGVydGllcyBhcmUgYWRkZWRcbiAgICBjb25zdCBvcHRpb25zS2V5cyA9IFtcbiAgICAgICdkZWZhdWx0VmFsdWUnLFxuICAgICAgJ29yZGluYWwnLFxuICAgICAgJ2NvbnRleHQnLFxuICAgICAgJ3JlcGxhY2UnLFxuICAgICAgJ2xuZycsXG4gICAgICAnbG5ncycsXG4gICAgICAnZmFsbGJhY2tMbmcnLFxuICAgICAgJ25zJyxcbiAgICAgICdrZXlTZXBhcmF0b3InLFxuICAgICAgJ25zU2VwYXJhdG9yJyxcbiAgICAgICdyZXR1cm5PYmplY3RzJyxcbiAgICAgICdyZXR1cm5EZXRhaWxzJyxcbiAgICAgICdqb2luQXJyYXlzJyxcbiAgICAgICdwb3N0UHJvY2VzcycsXG4gICAgICAnaW50ZXJwb2xhdGlvbicsXG4gICAgXTtcblxuICAgIGNvbnN0IHVzZU9wdGlvbnNSZXBsYWNlRm9yRGF0YSA9IG9wdGlvbnMucmVwbGFjZSAmJiAhaXNTdHJpbmcob3B0aW9ucy5yZXBsYWNlKTtcbiAgICBsZXQgZGF0YSA9IHVzZU9wdGlvbnNSZXBsYWNlRm9yRGF0YSA/IG9wdGlvbnMucmVwbGFjZSA6IG9wdGlvbnM7XG4gICAgaWYgKHVzZU9wdGlvbnNSZXBsYWNlRm9yRGF0YSAmJiB0eXBlb2Ygb3B0aW9ucy5jb3VudCAhPT0gJ3VuZGVmaW5lZCcpIHtcbiAgICAgIGRhdGEgPSB7IC4uLmRhdGEsIGNvdW50OiBvcHRpb25zLmNvdW50IH07XG4gICAgfVxuXG4gICAgaWYgKHRoaXMub3B0aW9ucy5pbnRlcnBvbGF0aW9uLmRlZmF1bHRWYXJpYWJsZXMpIHtcbiAgICAgIGRhdGEgPSB7IC4uLnRoaXMub3B0aW9ucy5pbnRlcnBvbGF0aW9uLmRlZmF1bHRWYXJpYWJsZXMsIC4uLmRhdGEgfTtcbiAgICB9XG5cbiAgICAvLyBhdm9pZCByZXBvcnRpbmcgb3B0aW9ucyAoZXhlY3B0IGNvdW50KSBhcyB1c2VkUGFyYW1zXG4gICAgaWYgKCF1c2VPcHRpb25zUmVwbGFjZUZvckRhdGEpIHtcbiAgICAgIGRhdGEgPSB7IC4uLmRhdGEgfTtcbiAgICAgIGZvciAoY29uc3Qga2V5IG9mIG9wdGlvbnNLZXlzKSB7XG4gICAgICAgIGRlbGV0ZSBkYXRhW2tleV07XG4gICAgICB9XG4gICAgfVxuXG4gICAgcmV0dXJuIGRhdGE7XG4gIH1cblxuICBzdGF0aWMgaGFzRGVmYXVsdFZhbHVlKG9wdGlvbnMpIHtcbiAgICBjb25zdCBwcmVmaXggPSAnZGVmYXVsdFZhbHVlJztcblxuICAgIGZvciAoY29uc3Qgb3B0aW9uIGluIG9wdGlvbnMpIHtcbiAgICAgIGlmIChcbiAgICAgICAgT2JqZWN0LnByb3RvdHlwZS5oYXNPd25Qcm9wZXJ0eS5jYWxsKG9wdGlvbnMsIG9wdGlvbikgJiZcbiAgICAgICAgb3B0aW9uLnN0YXJ0c1dpdGgocHJlZml4KSAmJlxuICAgICAgICB1bmRlZmluZWQgIT09IG9wdGlvbnNbb3B0aW9uXVxuICAgICAgKSB7XG4gICAgICAgIHJldHVybiB0cnVlO1xuICAgICAgfVxuICAgIH1cblxuICAgIHJldHVybiBmYWxzZTtcbiAgfVxufVxuXG5leHBvcnQgZGVmYXVsdCBUcmFuc2xhdG9yO1xuIiwiaW1wb3J0IGJhc2VMb2dnZXIgZnJvbSAnLi9sb2dnZXIuanMnO1xuaW1wb3J0IHsgZ2V0Q2xlYW5lZENvZGUsIGlzU3RyaW5nIH0gZnJvbSAnLi91dGlscy5qcyc7XG5cbmNsYXNzIExhbmd1YWdlVXRpbCB7XG4gIGNvbnN0cnVjdG9yKG9wdGlvbnMsIGxvZ2dlciA9IGJhc2VMb2dnZXIpIHtcbiAgICB0aGlzLm9wdGlvbnMgPSBvcHRpb25zO1xuXG4gICAgdGhpcy5zdXBwb3J0ZWRMbmdzID0gdGhpcy5vcHRpb25zLnN1cHBvcnRlZExuZ3MgfHwgZmFsc2U7XG4gICAgdGhpcy5sb2dnZXIgPSBsb2dnZXIuY3JlYXRlKCdsYW5ndWFnZVV0aWxzJyk7XG4gICAgdGhpcy5yZXNvbHZlSGllcmFyY2h5Q2FjaGUgPSB7fTtcbiAgICB0aGlzLmZvcm1hdHRlZENvZGVzID0gbmV3IE1hcCgpO1xuICB9XG5cbiAgY2xlYXJDYWNoZSgpIHtcbiAgICB0aGlzLnJlc29sdmVIaWVyYXJjaHlDYWNoZSA9IHt9O1xuICAgIHRoaXMuZm9ybWF0dGVkQ29kZXMuY2xlYXIoKTtcbiAgfVxuXG4gIGdldFNjcmlwdFBhcnRGcm9tQ29kZShjb2RlKSB7XG4gICAgY29kZSA9IGdldENsZWFuZWRDb2RlKGNvZGUpO1xuICAgIGlmICghY29kZSB8fCAhY29kZS5pbmNsdWRlcygnLScpKSByZXR1cm4gbnVsbDtcblxuICAgIGNvbnN0IHAgPSBjb2RlLnNwbGl0KCctJyk7XG4gICAgaWYgKHAubGVuZ3RoID09PSAyKSByZXR1cm4gbnVsbDtcbiAgICBwLnBvcCgpO1xuICAgIGlmIChwW3AubGVuZ3RoIC0gMV0udG9Mb3dlckNhc2UoKSA9PT0gJ3gnKSByZXR1cm4gbnVsbDtcbiAgICByZXR1cm4gdGhpcy5mb3JtYXRMYW5ndWFnZUNvZGUocC5qb2luKCctJykpO1xuICB9XG5cbiAgZ2V0TGFuZ3VhZ2VQYXJ0RnJvbUNvZGUoY29kZSkge1xuICAgIGNvZGUgPSBnZXRDbGVhbmVkQ29kZShjb2RlKTtcbiAgICBpZiAoIWNvZGUpIHJldHVybiBjb2RlO1xuICAgIC8vIGZvcm1hdHRlZCBsaWtlIHRoZSBsYW5ndWFnZSBwYXJ0IG9mIGEgY29kZSB3aXRoIHN1YnRhZ3M6ICdBUicgaXMgJ2FyJyBhcyAnQVItRUcnIGdpdmVzICdhcidcbiAgICBpZiAoIWNvZGUuaW5jbHVkZXMoJy0nKSkgcmV0dXJuIHRoaXMuZm9ybWF0TGFuZ3VhZ2VDb2RlKGNvZGUpO1xuXG4gICAgY29uc3QgcCA9IGNvZGUuc3BsaXQoJy0nKTtcbiAgICByZXR1cm4gdGhpcy5mb3JtYXRMYW5ndWFnZUNvZGUocFswXSk7XG4gIH1cblxuICAvLyBDYW5vbmljYWwgZm9ybSBvZiBhIGNvZGUgd2l0aCBzdWJ0YWdzICgnZW4tdXMnIC0+ICdlbi1VUycsICdpdy1JTCcgLT4gJ2hlLUlMJywgYXMgYmVmb3JlIHYyNyk7IGEgY29kZVxuICAvLyB3aXRob3V0IHN1YnRhZ3Mgb25seSBnZXRzIGl0cyBjYW5vbmljYWwgY2FzaW5nICgnRU4nIC0+ICdlbicsICdUTCcgLT4gJ3RsJyksIGFsaWFzZXMgc3RheSAoJ3RsJywgJ2l3JykuIEEgY29kZVxuICAvLyB0aGF0IGlzIG5vdCBCQ1AgNDcgKGdldENhbm9uaWNhbExvY2FsZXMgdGhyb3dzKSBzdGF5cyBhcyBpdCBpcy4gY2xlYW5Db2RlOiBmYWxzZSBrZWVwcyBhIGNvZGUgd2l0aG91dFxuICAvLyBzdWJ0YWdzIGFzIGl0IGlzIChiZWZvcmUgdjI3KS5cbiAgZm9ybWF0TGFuZ3VhZ2VDb2RlKGNvZGUpIHtcbiAgICBpZiAoIWlzU3RyaW5nKGNvZGUpKSByZXR1cm4gY29kZTtcbiAgICBsZXQgZm9ybWF0dGVkID0gdGhpcy5mb3JtYXR0ZWRDb2Rlcy5nZXQoY29kZSk7XG4gICAgaWYgKGZvcm1hdHRlZCAhPT0gdW5kZWZpbmVkKSByZXR1cm4gZm9ybWF0dGVkO1xuICAgIGZvcm1hdHRlZCA9IHRoaXMuZm9ybWF0VW5jYWNoZWQoY29kZSk7XG4gICAgLy8gcG9ueXRhaWw6IGNvZGVzIGNvbWUgZnJvbSBvdXRzaWRlIChkZXRlY3RvcnMpLCBzbyB0aGUgY2FjaGUgaXMgZW1wdGllZCBhdCAxMDAwIGNvZGVzIGluc3RlYWQgb2YgZ3Jvd2luZ1xuICAgIGlmICh0aGlzLmZvcm1hdHRlZENvZGVzLnNpemUgPj0gMTAwMCkgdGhpcy5mb3JtYXR0ZWRDb2Rlcy5jbGVhcigpO1xuICAgIHRoaXMuZm9ybWF0dGVkQ29kZXMuc2V0KGNvZGUsIGZvcm1hdHRlZCk7XG4gICAgcmV0dXJuIGZvcm1hdHRlZDtcbiAgfVxuXG4gIGZvcm1hdFVuY2FjaGVkKGNvZGUpIHtcbiAgICBjb25zdCBoYXNTdWJ0YWdzID0gY29kZS5pbmNsdWRlcygnLScpO1xuICAgIGlmIChoYXNTdWJ0YWdzIHx8IHRoaXMub3B0aW9ucy5jbGVhbkNvZGUgIT09IGZhbHNlKSB7XG4gICAgICBsZXQgY2Fub25pY2FsO1xuICAgICAgdHJ5IHtcbiAgICAgICAgY2Fub25pY2FsID0gSW50bC5nZXRDYW5vbmljYWxMb2NhbGVzKGNvZGUpWzBdO1xuICAgICAgfSBjYXRjaCAoZSkge1xuICAgICAgICAvKiBmYWxsIHRocm91Z2ggKi9cbiAgICAgIH1cbiAgICAgIGlmIChjYW5vbmljYWwgJiYgKGhhc1N1YnRhZ3MgfHwgY2Fub25pY2FsLnRvTG93ZXJDYXNlKCkgPT09IGNvZGUudG9Mb3dlckNhc2UoKSkpIHtcbiAgICAgICAgcmV0dXJuIHRoaXMub3B0aW9ucy5sb3dlckNhc2VMbmcgPyBjYW5vbmljYWwudG9Mb3dlckNhc2UoKSA6IGNhbm9uaWNhbDtcbiAgICAgIH1cbiAgICAgIC8vIGFuIGFsaWFzIEludGwgd291bGQgcmVwbGFjZSAoJ1RMJyAtPiAnZmlsJywgJ0lXJyAtPiAnaGUnKTogb25seSBpdHMgY2FzaW5nIGNoYW5nZXMgKCd0bCcsICdpdycpXG4gICAgICBpZiAoY2Fub25pY2FsKSByZXR1cm4gY29kZS50b0xvd2VyQ2FzZSgpO1xuICAgIH1cbiAgICByZXR1cm4gdGhpcy5vcHRpb25zLmxvd2VyQ2FzZUxuZyB8fCAodGhpcy5vcHRpb25zLmNsZWFuQ29kZSAmJiAhaGFzU3VidGFncylcbiAgICAgID8gY29kZS50b0xvd2VyQ2FzZSgpXG4gICAgICA6IGNvZGU7XG4gIH1cblxuICBpc1N1cHBvcnRlZENvZGUoY29kZSkge1xuICAgIGlmICh0aGlzLm9wdGlvbnMubG9hZCA9PT0gJ2xhbmd1YWdlT25seScgfHwgdGhpcy5vcHRpb25zLm5vbkV4cGxpY2l0U3VwcG9ydGVkTG5ncykge1xuICAgICAgY29kZSA9IHRoaXMuZ2V0TGFuZ3VhZ2VQYXJ0RnJvbUNvZGUoY29kZSk7XG4gICAgfVxuICAgIGlmICghdGhpcy5zdXBwb3J0ZWRMbmdzIHx8ICF0aGlzLnN1cHBvcnRlZExuZ3MubGVuZ3RoKSByZXR1cm4gdHJ1ZTtcbiAgICBpZiAoIUFycmF5LmlzQXJyYXkodGhpcy5zdXBwb3J0ZWRMbmdzKSkgcmV0dXJuIHRoaXMuc3VwcG9ydGVkTG5ncy5pbmNsdWRlcyhjb2RlKTtcbiAgICAvLyBjb21wYXJlZCBmb3JtYXR0ZWQsIGxpa2UgZXZlcnkgb3RoZXIgY29kZTogJ3B0LWJyJyBhbmQgJ3B0LUJSJyBtYXRjaCwgYWxsIGxvd2VyY2FzZSB3aXRoIGxvd2VyQ2FzZUxuZ1xuICAgIGNvbnN0IGZvcm1hdHRlZCA9IHRoaXMuZm9ybWF0TGFuZ3VhZ2VDb2RlKGNvZGUpO1xuICAgIHJldHVybiB0aGlzLnN1cHBvcnRlZExuZ3Muc29tZShcbiAgICAgIChzdXBwb3J0ZWRMbmcpID0+IHRoaXMuZm9ybWF0TGFuZ3VhZ2VDb2RlKHN1cHBvcnRlZExuZykgPT09IGZvcm1hdHRlZCxcbiAgICApO1xuICB9XG5cbiAgZ2V0QmVzdE1hdGNoRnJvbUNvZGVzKGNvZGVzKSB7XG4gICAgaWYgKCFjb2RlcykgcmV0dXJuIG51bGw7XG5cbiAgICBsZXQgZm91bmQ7XG5cbiAgICAvLyBwaWNrIGZpcnN0IHN1cHBvcnRlZCBjb2RlIG9yIGlmIG5vIHJlc3RyaWN0aW9uIHBpY2sgdGhlIGZpcnN0IG9uZSAoaGlnaGVzdCBwcmlvKVxuICAgIGNvZGVzLmZvckVhY2goKGNvZGUpID0+IHtcbiAgICAgIGlmIChmb3VuZCkgcmV0dXJuO1xuICAgICAgY29uc3QgY2xlYW5lZExuZyA9IHRoaXMuZm9ybWF0TGFuZ3VhZ2VDb2RlKGNvZGUpO1xuICAgICAgaWYgKCF0aGlzLm9wdGlvbnMuc3VwcG9ydGVkTG5ncyB8fCB0aGlzLmlzU3VwcG9ydGVkQ29kZShjbGVhbmVkTG5nKSkgZm91bmQgPSBjbGVhbmVkTG5nO1xuICAgIH0pO1xuXG4gICAgLy8gaWYgd2UgZ290IG5vIG1hdGNoIGluIHN1cHBvcnRlZExuZ3MgeWV0IC0gY2hlY2sgZm9yIHNpbWlsYXIgbG9jYWxlc1xuICAgIC8vIGZpcnN0ICBkZS1DSCAtLT4gZGVcbiAgICAvLyBzZWNvbmQgZGUtQ0ggLS0+IGRlLURFXG4gICAgaWYgKCFmb3VuZCAmJiB0aGlzLm9wdGlvbnMuc3VwcG9ydGVkTG5ncykge1xuICAgICAgY29kZXMuZm9yRWFjaCgoY29kZSkgPT4ge1xuICAgICAgICBpZiAoZm91bmQpIHJldHVybjtcblxuICAgICAgICBjb25zdCBsbmdTY09ubHkgPSB0aGlzLmdldFNjcmlwdFBhcnRGcm9tQ29kZShjb2RlKTtcblxuICAgICAgICBpZiAodGhpcy5pc1N1cHBvcnRlZENvZGUobG5nU2NPbmx5KSkgcmV0dXJuIChmb3VuZCA9IGxuZ1NjT25seSk7XG5cbiAgICAgICAgY29uc3QgbG5nT25seSA9IHRoaXMuZ2V0TGFuZ3VhZ2VQYXJ0RnJvbUNvZGUoY29kZSk7XG5cbiAgICAgICAgaWYgKHRoaXMuaXNTdXBwb3J0ZWRDb2RlKGxuZ09ubHkpKSByZXR1cm4gKGZvdW5kID0gbG5nT25seSk7XG5cbiAgICAgICAgZm91bmQgPSB0aGlzLm9wdGlvbnMuc3VwcG9ydGVkTG5nc1xuICAgICAgICAgIC5tYXAoKHN1cHBvcnRlZExuZykgPT4gdGhpcy5mb3JtYXRMYW5ndWFnZUNvZGUoc3VwcG9ydGVkTG5nKSlcbiAgICAgICAgICAuZmluZCgoc3VwcG9ydGVkTG5nKSA9PiB7XG4gICAgICAgICAgICBpZiAoc3VwcG9ydGVkTG5nID09PSBsbmdPbmx5KSByZXR1cm4gdHJ1ZTtcbiAgICAgICAgICAgIGlmICghc3VwcG9ydGVkTG5nLmluY2x1ZGVzKCctJykgJiYgIWxuZ09ubHkuaW5jbHVkZXMoJy0nKSkgcmV0dXJuIGZhbHNlO1xuICAgICAgICAgICAgaWYgKFxuICAgICAgICAgICAgICBzdXBwb3J0ZWRMbmcuaW5jbHVkZXMoJy0nKSAmJlxuICAgICAgICAgICAgICAhbG5nT25seS5pbmNsdWRlcygnLScpICYmXG4gICAgICAgICAgICAgIHN1cHBvcnRlZExuZy5zbGljZSgwLCBzdXBwb3J0ZWRMbmcuaW5kZXhPZignLScpKSA9PT0gbG5nT25seVxuICAgICAgICAgICAgKVxuICAgICAgICAgICAgICByZXR1cm4gdHJ1ZTtcbiAgICAgICAgICAgIHJldHVybiBmYWxzZTtcbiAgICAgICAgICB9KTtcbiAgICAgIH0pO1xuICAgIH1cbiAgICAvLyBpZiBub3RoaW5nIGZvdW5kLCB1c2UgZmFsbGJhY2tMbmdcbiAgICBpZiAoIWZvdW5kKSBmb3VuZCA9IHRoaXMuZ2V0RmFsbGJhY2tDb2Rlcyh0aGlzLm9wdGlvbnMuZmFsbGJhY2tMbmcpWzBdO1xuXG4gICAgcmV0dXJuIGZvdW5kO1xuICB9XG5cbiAgZ2V0RmFsbGJhY2tDb2RlcyhmYWxsYmFja3MsIGNvZGUpIHtcbiAgICBpZiAoIWZhbGxiYWNrcykgcmV0dXJuIFtdO1xuICAgIGlmICh0eXBlb2YgZmFsbGJhY2tzID09PSAnZnVuY3Rpb24nKSBmYWxsYmFja3MgPSBmYWxsYmFja3MoY29kZSk7XG4gICAgaWYgKGlzU3RyaW5nKGZhbGxiYWNrcykpIGZhbGxiYWNrcyA9IFtmYWxsYmFja3NdO1xuICAgIGlmIChBcnJheS5pc0FycmF5KGZhbGxiYWNrcykpIHJldHVybiBmYWxsYmFja3M7XG5cbiAgICBjb25zdCBnZXRPd25GYWxsYmFjayA9IChrZXkpID0+XG4gICAgICBPYmplY3QucHJvdG90eXBlLmhhc093blByb3BlcnR5LmNhbGwoZmFsbGJhY2tzLCBrZXkpID8gZmFsbGJhY2tzW2tleV0gOiB1bmRlZmluZWQ7XG4gICAgaWYgKCFjb2RlKSByZXR1cm4gZ2V0T3duRmFsbGJhY2soJ2RlZmF1bHQnKSB8fCBbXTtcblxuICAgIC8vIGFzc3VtZSB3ZSBoYXZlIGFuIG9iamVjdCBkZWZpbmluZyBmYWxsYmFja3NcbiAgICBsZXQgZm91bmQgPSBnZXRPd25GYWxsYmFjayhjb2RlKTtcbiAgICBpZiAoIWZvdW5kKSBmb3VuZCA9IGdldE93bkZhbGxiYWNrKHRoaXMuZ2V0U2NyaXB0UGFydEZyb21Db2RlKGNvZGUpKTtcbiAgICBpZiAoIWZvdW5kKSBmb3VuZCA9IGdldE93bkZhbGxiYWNrKHRoaXMuZm9ybWF0TGFuZ3VhZ2VDb2RlKGNvZGUpKTtcbiAgICBpZiAoIWZvdW5kKSBmb3VuZCA9IGdldE93bkZhbGxiYWNrKHRoaXMuZ2V0TGFuZ3VhZ2VQYXJ0RnJvbUNvZGUoY29kZSkpO1xuICAgIGlmICghZm91bmQpIGZvdW5kID0gZ2V0T3duRmFsbGJhY2soJ2RlZmF1bHQnKTtcblxuICAgIHJldHVybiBmb3VuZCB8fCBbXTtcbiAgfVxuXG4gIHRvUmVzb2x2ZUhpZXJhcmNoeShjb2RlLCBmYWxsYmFja0NvZGUpIHtcbiAgICBjb25zdCBmYWxsYmFja0xuZyA9IHRoaXMub3B0aW9ucy5mYWxsYmFja0xuZztcbiAgICAvLyBqb2luIHNvIGluLXBsYWNlIGFycmF5IG11dGF0aW9uIChmYWxsYmFja0xuZy5wdXNoKC4uLikpIGFsc28gaW52YWxpZGF0ZXMsIG5vdCBvbmx5IHJlYXNzaWdubWVudFxuICAgIGNvbnN0IGZhbGxiYWNrTG5nS2V5ID0gQXJyYXkuaXNBcnJheShmYWxsYmFja0xuZykgPyBmYWxsYmFja0xuZy5qb2luKCd8JykgOiBmYWxsYmFja0xuZztcbiAgICBpZiAoZmFsbGJhY2tMbmdLZXkgIT09IHRoaXMuX2NhY2hlZEZhbGxiYWNrTG5nKSB7XG4gICAgICB0aGlzLnJlc29sdmVIaWVyYXJjaHlDYWNoZSA9IHt9O1xuICAgICAgdGhpcy5fY2FjaGVkRmFsbGJhY2tMbmcgPSBmYWxsYmFja0xuZ0tleTtcbiAgICB9XG5cbiAgICBjb25zdCBoYXNDYWNoZWFibGVGYWxsYmFjayA9XG4gICAgICBmYWxsYmFja0NvZGUgPT09IHVuZGVmaW5lZCB8fCBmYWxsYmFja0NvZGUgPT09IGZhbHNlIHx8IGlzU3RyaW5nKGZhbGxiYWNrQ29kZSk7XG4gICAgY29uc3QgdXNlc1VuY2FjaGVhYmxlT3B0aW9uc0ZhbGxiYWNrID1cbiAgICAgIGZhbGxiYWNrQ29kZSA9PT0gdW5kZWZpbmVkICYmIHR5cGVvZiB0aGlzLm9wdGlvbnMuZmFsbGJhY2tMbmcgPT09ICdmdW5jdGlvbic7XG4gICAgY29uc3QgY2FjaGVhYmxlID0gaXNTdHJpbmcoY29kZSkgJiYgaGFzQ2FjaGVhYmxlRmFsbGJhY2sgJiYgIXVzZXNVbmNhY2hlYWJsZU9wdGlvbnNGYWxsYmFjaztcbiAgICBsZXQgY2FjaGVLZXkgPSBudWxsO1xuICAgIGlmIChjYWNoZWFibGUpIHtcbiAgICAgIGxldCBmYWxsYmFja0NhY2hlS2V5O1xuICAgICAgaWYgKGZhbGxiYWNrQ29kZSA9PT0gdW5kZWZpbmVkKSBmYWxsYmFja0NhY2hlS2V5ID0gJ3VuZGVmaW5lZCc7XG4gICAgICBlbHNlIGlmIChmYWxsYmFja0NvZGUgPT09IGZhbHNlKSBmYWxsYmFja0NhY2hlS2V5ID0gJ2Jvb2xlYW46ZmFsc2UnO1xuICAgICAgZWxzZSBmYWxsYmFja0NhY2hlS2V5ID0gYHN0cmluZzoke2ZhbGxiYWNrQ29kZX1gO1xuICAgICAgY2FjaGVLZXkgPSBgJHtjb2RlLmxlbmd0aH06JHtjb2RlfXwke2ZhbGxiYWNrQ2FjaGVLZXl9YDtcbiAgICB9XG4gICAgaWYgKGNhY2hlS2V5ICE9PSBudWxsKSB7XG4gICAgICBjb25zdCBjYWNoZWQgPSB0aGlzLnJlc29sdmVIaWVyYXJjaHlDYWNoZVtjYWNoZUtleV07XG4gICAgICBpZiAoY2FjaGVkICE9PSB1bmRlZmluZWQpIHJldHVybiBjYWNoZWQuc2xpY2UoKTtcbiAgICB9XG5cbiAgICBjb25zdCBmYWxsYmFja0NvZGVzID0gdGhpcy5nZXRGYWxsYmFja0NvZGVzKFxuICAgICAgKGZhbGxiYWNrQ29kZSA9PT0gZmFsc2UgPyBbXSA6IGZhbGxiYWNrQ29kZSkgfHwgdGhpcy5vcHRpb25zLmZhbGxiYWNrTG5nIHx8IFtdLFxuICAgICAgY29kZSxcbiAgICApO1xuXG4gICAgY29uc3QgY29kZXMgPSBbXTtcbiAgICBjb25zdCBhZGRDb2RlID0gKGMpID0+IHtcbiAgICAgIGlmICghYykgcmV0dXJuO1xuICAgICAgaWYgKHRoaXMuaXNTdXBwb3J0ZWRDb2RlKGMpKSB7XG4gICAgICAgIGNvZGVzLnB1c2goYyk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICB0aGlzLmxvZ2dlci53YXJuKGByZWplY3RpbmcgbGFuZ3VhZ2UgY29kZSBub3QgZm91bmQgaW4gc3VwcG9ydGVkTG5nczogJHtjfWApO1xuICAgICAgfVxuICAgIH07XG5cbiAgICBpZiAoaXNTdHJpbmcoY29kZSkgJiYgKGNvZGUuaW5jbHVkZXMoJy0nKSB8fCBjb2RlLmluY2x1ZGVzKCdfJykpKSB7XG4gICAgICBpZiAodGhpcy5vcHRpb25zLmxvYWQgIT09ICdsYW5ndWFnZU9ubHknKSBhZGRDb2RlKHRoaXMuZm9ybWF0TGFuZ3VhZ2VDb2RlKGNvZGUpKTtcbiAgICAgIGlmICh0aGlzLm9wdGlvbnMubG9hZCAhPT0gJ2xhbmd1YWdlT25seScgJiYgdGhpcy5vcHRpb25zLmxvYWQgIT09ICdjdXJyZW50T25seScpXG4gICAgICAgIGFkZENvZGUodGhpcy5nZXRTY3JpcHRQYXJ0RnJvbUNvZGUoY29kZSkpO1xuICAgICAgaWYgKHRoaXMub3B0aW9ucy5sb2FkICE9PSAnY3VycmVudE9ubHknKSBhZGRDb2RlKHRoaXMuZ2V0TGFuZ3VhZ2VQYXJ0RnJvbUNvZGUoY29kZSkpO1xuICAgIH0gZWxzZSBpZiAoaXNTdHJpbmcoY29kZSkpIHtcbiAgICAgIGFkZENvZGUodGhpcy5mb3JtYXRMYW5ndWFnZUNvZGUoY29kZSkpO1xuICAgIH1cblxuICAgIGZhbGxiYWNrQ29kZXMuZm9yRWFjaCgoZmMpID0+IHtcbiAgICAgIC8vIGNvbXBhcmUgdGhlIGZvcm1hdHRlZCBjb2RlLCBzbyBhIGZhbGxiYWNrIGxpa2UgJ2RlLWNoJyBkb2Vzbid0IHJlcGVhdCAnZGUtQ0gnXG4gICAgICBjb25zdCBmb3JtYXR0ZWRGYyA9IHRoaXMuZm9ybWF0TGFuZ3VhZ2VDb2RlKGZjKTtcbiAgICAgIGlmICghY29kZXMuaW5jbHVkZXMoZm9ybWF0dGVkRmMpKSBhZGRDb2RlKGZvcm1hdHRlZEZjKTtcbiAgICB9KTtcblxuICAgIGlmIChjYWNoZUtleSAhPT0gbnVsbCkge1xuICAgICAgLy8gcG9ueXRhaWw6IGNvZGVzIGNvbWUgZnJvbSBvdXRzaWRlIChkZXRlY3RvcnMpLCBzbyB0aGUgY2FjaGUgaXMgZW1wdGllZCBhdCAxMDAwIGNvZGVzLCBhcyBmb3JtYXR0ZWRDb2Rlc1xuICAgICAgaWYgKE9iamVjdC5rZXlzKHRoaXMucmVzb2x2ZUhpZXJhcmNoeUNhY2hlKS5sZW5ndGggPj0gMTAwMCkgdGhpcy5yZXNvbHZlSGllcmFyY2h5Q2FjaGUgPSB7fTtcbiAgICAgIHRoaXMucmVzb2x2ZUhpZXJhcmNoeUNhY2hlW2NhY2hlS2V5XSA9IGNvZGVzO1xuICAgICAgcmV0dXJuIGNvZGVzLnNsaWNlKCk7XG4gICAgfVxuXG4gICAgcmV0dXJuIGNvZGVzO1xuICB9XG59XG5cbmV4cG9ydCBkZWZhdWx0IExhbmd1YWdlVXRpbDtcbiIsImltcG9ydCBiYXNlTG9nZ2VyIGZyb20gJy4vbG9nZ2VyLmpzJztcbmltcG9ydCB7IGdldENsZWFuZWRDb2RlIH0gZnJvbSAnLi91dGlscy5qcydcblxuY29uc3Qgc3VmZml4ZXNPcmRlciA9IHtcbiAgemVybzogMCxcbiAgb25lOiAxLFxuICB0d286IDIsXG4gIGZldzogMyxcbiAgbWFueTogNCxcbiAgb3RoZXI6IDUsXG59O1xuXG5jb25zdCBkdW1teVJ1bGUgPSB7XG4gIHNlbGVjdDogKGNvdW50KSA9PiBjb3VudCA9PT0gMSA/ICdvbmUnIDogJ290aGVyJyxcbiAgcmVzb2x2ZWRPcHRpb25zOiAoKSA9PiAoe1xuICAgIHBsdXJhbENhdGVnb3JpZXM6IFsnb25lJywgJ290aGVyJ11cbiAgfSlcbn07XG5cbmNsYXNzIFBsdXJhbFJlc29sdmVyIHtcbiAgY29uc3RydWN0b3IobGFuZ3VhZ2VVdGlscywgb3B0aW9ucyA9IHt9LCBsb2dnZXIgPSBiYXNlTG9nZ2VyKSB7XG4gICAgdGhpcy5sYW5ndWFnZVV0aWxzID0gbGFuZ3VhZ2VVdGlscztcbiAgICB0aGlzLm9wdGlvbnMgPSBvcHRpb25zO1xuXG4gICAgdGhpcy5sb2dnZXIgPSBsb2dnZXIuY3JlYXRlKCdwbHVyYWxSZXNvbHZlcicpO1xuXG4gICAgLy8gQ2FjaGUgY2FsbHMgdG8gSW50bC5QbHVyYWxSdWxlcywgc2luY2UgcmVwZWF0ZWQgY2FsbHMgY2FuIGJlIHNsb3cgaW4gcnVudGltZXMgbGlrZSBSZWFjdCBOYXRpdmVcbiAgICAvLyBhbmQgdGhlIG1lbW9yeSB1c2FnZSBkaWZmZXJlbmNlIGlzIG5lZ2xpZ2libGVcbiAgICB0aGlzLnBsdXJhbFJ1bGVzQ2FjaGUgPSB7fTtcbiAgfVxuXG4gIGNsZWFyQ2FjaGUoKSB7XG4gICAgdGhpcy5wbHVyYWxSdWxlc0NhY2hlID0ge307XG4gIH1cblxuICBnZXRSdWxlKGNvZGUsIG9wdGlvbnMgPSB7fSkge1xuICAgIGNvbnN0IGNsZWFuZWRDb2RlID0gZ2V0Q2xlYW5lZENvZGUoY29kZSA9PT0gJ2RldicgPyAnZW4nIDogY29kZSk7XG4gICAgY29uc3QgdHlwZSA9IG9wdGlvbnMub3JkaW5hbCA/ICdvcmRpbmFsJyA6ICdjYXJkaW5hbCc7XG4gICAgY29uc3QgY2FjaGVLZXkgPSBKU09OLnN0cmluZ2lmeSh7IGNsZWFuZWRDb2RlLCB0eXBlIH0pO1xuXG4gICAgaWYgKGNhY2hlS2V5IGluIHRoaXMucGx1cmFsUnVsZXNDYWNoZSkge1xuICAgICAgcmV0dXJuIHRoaXMucGx1cmFsUnVsZXNDYWNoZVtjYWNoZUtleV07XG4gICAgfVxuXG4gICAgbGV0IHJ1bGU7XG5cbiAgICB0cnkge1xuICAgICAgcnVsZSA9IG5ldyBJbnRsLlBsdXJhbFJ1bGVzKGNsZWFuZWRDb2RlLCB7IHR5cGUgfSk7XG4gICAgfSBjYXRjaCAoZXJyKSB7XG4gICAgICBpZiAodHlwZW9mIEludGwgPT09ICd1bmRlZmluZWQnKSB7XG4gICAgICAgIHRoaXMubG9nZ2VyLmVycm9yKCdObyBJbnRsIHN1cHBvcnQsIHBsZWFzZSB1c2UgYW4gSW50bCBwb2x5ZmlsbCEnKTtcbiAgICAgICAgcmV0dXJuIGR1bW15UnVsZTtcbiAgICAgIH1cbiAgICAgIGlmICghY29kZS5tYXRjaCgvLXxfLykpIHJldHVybiBkdW1teVJ1bGU7XG4gICAgICBjb25zdCBsbmdQYXJ0ID0gdGhpcy5sYW5ndWFnZVV0aWxzLmdldExhbmd1YWdlUGFydEZyb21Db2RlKGNvZGUpO1xuICAgICAgcnVsZSA9IHRoaXMuZ2V0UnVsZShsbmdQYXJ0LCBvcHRpb25zKTtcbiAgICB9XG5cbiAgICAvLyBwb255dGFpbDogY29kZXMgY29tZSBmcm9tIG91dHNpZGUgKGRldGVjdG9ycyksIHNvIHRoZSBjYWNoZSBpcyBlbXB0aWVkIGF0IDEwMDAgcnVsZXMsIGFzIGZvcm1hdHRlZENvZGVzXG4gICAgaWYgKE9iamVjdC5rZXlzKHRoaXMucGx1cmFsUnVsZXNDYWNoZSkubGVuZ3RoID49IDEwMDApIHRoaXMucGx1cmFsUnVsZXNDYWNoZSA9IHt9O1xuICAgIHRoaXMucGx1cmFsUnVsZXNDYWNoZVtjYWNoZUtleV0gPSBydWxlO1xuICAgIHJldHVybiBydWxlO1xuICB9XG5cbiAgbmVlZHNQbHVyYWwoY29kZSwgb3B0aW9ucyA9IHt9KSB7XG4gICAgbGV0IHJ1bGUgPSB0aGlzLmdldFJ1bGUoY29kZSwgb3B0aW9ucyk7XG4gICAgaWYgKCFydWxlKSBydWxlID0gdGhpcy5nZXRSdWxlKCdkZXYnLCBvcHRpb25zKTtcbiAgICByZXR1cm4gcnVsZT8ucmVzb2x2ZWRPcHRpb25zKCkucGx1cmFsQ2F0ZWdvcmllcy5sZW5ndGggPiAxO1xuICB9XG5cbiAgZ2V0UGx1cmFsRm9ybXNPZktleShjb2RlLCBrZXksIG9wdGlvbnMgPSB7fSkge1xuICAgIHJldHVybiB0aGlzLmdldFN1ZmZpeGVzKGNvZGUsIG9wdGlvbnMpLm1hcCgoc3VmZml4KSA9PiBgJHtrZXl9JHtzdWZmaXh9YCk7XG4gIH1cblxuICBnZXRTdWZmaXhlcyhjb2RlLCBvcHRpb25zID0ge30pIHtcbiAgICBsZXQgcnVsZSA9IHRoaXMuZ2V0UnVsZShjb2RlLCBvcHRpb25zKTtcbiAgICBpZiAoIXJ1bGUpIHJ1bGUgPSB0aGlzLmdldFJ1bGUoJ2RldicsIG9wdGlvbnMpO1xuICAgIGlmICghcnVsZSkgcmV0dXJuIFtdO1xuXG4gICAgcmV0dXJuIHJ1bGUucmVzb2x2ZWRPcHRpb25zKCkucGx1cmFsQ2F0ZWdvcmllc1xuICAgICAgLnNvcnQoKHBsdXJhbENhdGVnb3J5MSwgcGx1cmFsQ2F0ZWdvcnkyKSA9PiBzdWZmaXhlc09yZGVyW3BsdXJhbENhdGVnb3J5MV0gLSBzdWZmaXhlc09yZGVyW3BsdXJhbENhdGVnb3J5Ml0pXG4gICAgICAubWFwKHBsdXJhbENhdGVnb3J5ID0+IGAke3RoaXMub3B0aW9ucy5wcmVwZW5kfSR7b3B0aW9ucy5vcmRpbmFsID8gYG9yZGluYWwke3RoaXMub3B0aW9ucy5wcmVwZW5kfWAgOiAnJ30ke3BsdXJhbENhdGVnb3J5fWApO1xuICB9XG5cbiAgZ2V0U3VmZml4KGNvZGUsIGNvdW50LCBvcHRpb25zID0ge30pIHtcbiAgICBjb25zdCBydWxlID0gdGhpcy5nZXRSdWxlKGNvZGUsIG9wdGlvbnMpO1xuXG4gICAgaWYgKHJ1bGUpIHtcbiAgICAgIC8vIEludGwuUGx1cmFsUnVsZXMgdGFrZXMgYSBudW1iZXIgb25seTogYSBCaWdJbnQgY291bnQgKGUuZy4gYSBDT1VOVCgqKSBmcm9tIGEgZGF0YWJhc2UgZHJpdmVyKSB0aHJld1xuICAgICAgY29uc3QgbiA9IHR5cGVvZiBjb3VudCA9PT0gJ2JpZ2ludCcgPyBOdW1iZXIoY291bnQpIDogY291bnQ7XG4gICAgICByZXR1cm4gYCR7dGhpcy5vcHRpb25zLnByZXBlbmR9JHtvcHRpb25zLm9yZGluYWwgPyBgb3JkaW5hbCR7dGhpcy5vcHRpb25zLnByZXBlbmR9YCA6ICcnfSR7cnVsZS5zZWxlY3Qobil9YDtcbiAgICB9XG5cbiAgICB0aGlzLmxvZ2dlci53YXJuKGBubyBwbHVyYWwgcnVsZSBmb3VuZCBmb3I6ICR7Y29kZX1gKTtcbiAgICByZXR1cm4gdGhpcy5nZXRTdWZmaXgoJ2RldicsIGNvdW50LCBvcHRpb25zKTtcbiAgfVxufVxuXG5leHBvcnQgZGVmYXVsdCBQbHVyYWxSZXNvbHZlcjtcbiIsImltcG9ydCB7XG4gIGdldFBhdGhXaXRoRGVmYXVsdHMsXG4gIGRlZXBGaW5kLFxuICBlc2NhcGUgYXMgdXRpbHNFc2NhcGUsXG4gIHJlZ2V4RXNjYXBlLFxuICBtYWtlU3RyaW5nLFxuICBpc1N0cmluZyxcbiAgc3BsaXRGb3JtYXRzLFxufSBmcm9tICcuL3V0aWxzLmpzJztcbmltcG9ydCBiYXNlTG9nZ2VyIGZyb20gJy4vbG9nZ2VyLmpzJztcblxuY29uc3QgZGVlcEZpbmRXaXRoRGVmYXVsdHMgPSAoXG4gIGRhdGEsXG4gIGRlZmF1bHREYXRhLFxuICBrZXksXG4gIGtleVNlcGFyYXRvciA9ICcuJyxcbiAgaWdub3JlSlNPTlN0cnVjdHVyZSA9IHRydWUsXG4pID0+IHtcbiAgbGV0IHBhdGggPSBnZXRQYXRoV2l0aERlZmF1bHRzKGRhdGEsIGRlZmF1bHREYXRhLCBrZXkpO1xuICAvLyBmYWxzZSwgMCBhbmQgJycgYXJlIHZhbHVlczsgbnVsbCBzdGlsbCBmYWxscyBiYWNrIHRvIGEgZmxhdCBrZXlcbiAgaWYgKHBhdGggPT0gbnVsbCAmJiBpZ25vcmVKU09OU3RydWN0dXJlICYmIGlzU3RyaW5nKGtleSkpIHtcbiAgICBwYXRoID0gZGVlcEZpbmQoZGF0YSwga2V5LCBrZXlTZXBhcmF0b3IpO1xuICAgIGlmIChwYXRoID09PSB1bmRlZmluZWQpIHBhdGggPSBkZWVwRmluZChkZWZhdWx0RGF0YSwga2V5LCBrZXlTZXBhcmF0b3IpO1xuICB9XG4gIHJldHVybiBwYXRoO1xufTtcblxuLy8gQSB2YWx1ZSBpbnNpZGUgdGhlIGB7IC4uLiB9YCBvcHRpb25zIG9mIGEgYCR0KGtleSwgeyAuLi4gfSlgLCBlc2NhcGVkIGZvciBhIEpTT04gc3RyaW5nOlxuLy8gaXQgY2FuIG5vdCBlbmQgdGhlIHN0cmluZywgYW5kIG5vIG1hcmt1cCByZWFjaGVzIHRoZSBvdXRwdXQgaWYgdGhlIG9wdGlvbnMgZG8gbm90IHBhcnNlLlxuY29uc3QgZXNjYXBlTmVzdGluZ09wdGlvbnNWYWx1ZSA9ICh2YWx1ZSkgPT5cbiAgbWFrZVN0cmluZyh2YWx1ZSkucmVwbGFjZShcbiAgICAvLyBlc2xpbnQtZGlzYWJsZS1uZXh0LWxpbmUgbm8tY29udHJvbC1yZWdleFxuICAgIC9bXCInXFxcXCY8PlxcdTAwMDAtXFx1MDAxZl0vZyxcbiAgICAoYykgPT4gYFxcXFx1JHtjLmNoYXJDb2RlQXQoMCkudG9TdHJpbmcoMTYpLnBhZFN0YXJ0KDQsICcwJyl9YCxcbiAgKTtcblxuY2xhc3MgSW50ZXJwb2xhdG9yIHtcbiAgY29uc3RydWN0b3Iob3B0aW9ucyA9IHt9LCBsb2dnZXIgPSBiYXNlTG9nZ2VyKSB7XG4gICAgdGhpcy5sb2dnZXIgPSBsb2dnZXIuY3JlYXRlKCdpbnRlcnBvbGF0b3InKTtcblxuICAgIHRoaXMub3B0aW9ucyA9IG9wdGlvbnM7XG4gICAgdGhpcy5mb3JtYXQgPSBvcHRpb25zPy5pbnRlcnBvbGF0aW9uPy5mb3JtYXQgfHwgKCh2YWx1ZSkgPT4gdmFsdWUpO1xuICAgIHRoaXMuaW5pdChvcHRpb25zKTtcbiAgfVxuXG4gIGluaXQob3B0aW9ucyA9IHt9KSB7XG4gICAgaWYgKCFvcHRpb25zLmludGVycG9sYXRpb24pIG9wdGlvbnMuaW50ZXJwb2xhdGlvbiA9IHsgZXNjYXBlVmFsdWU6IHRydWUgfTtcblxuICAgIGNvbnN0IHtcbiAgICAgIGVzY2FwZSxcbiAgICAgIGVzY2FwZVZhbHVlLFxuICAgICAgdXNlUmF3VmFsdWVUb0VzY2FwZSxcbiAgICAgIHByZWZpeCxcbiAgICAgIHN1ZmZpeCxcbiAgICAgIGZvcm1hdFNlcGFyYXRvcixcbiAgICAgIHVuZXNjYXBlU3VmZml4LFxuICAgICAgdW5lc2NhcGVQcmVmaXgsXG4gICAgICBuZXN0aW5nUHJlZml4LFxuICAgICAgbmVzdGluZ1N1ZmZpeCxcbiAgICAgIG5lc3RpbmdPcHRpb25zU2VwYXJhdG9yLFxuICAgICAgbWF4UmVwbGFjZXMsXG4gICAgICBhbHdheXNGb3JtYXQsXG4gICAgfSA9IG9wdGlvbnMuaW50ZXJwb2xhdGlvbjtcblxuICAgIHRoaXMuZXNjYXBlID0gZXNjYXBlICE9PSB1bmRlZmluZWQgPyBlc2NhcGUgOiB1dGlsc0VzY2FwZTtcbiAgICB0aGlzLmVzY2FwZVZhbHVlID0gZXNjYXBlVmFsdWUgIT09IHVuZGVmaW5lZCA/IGVzY2FwZVZhbHVlIDogdHJ1ZTtcbiAgICB0aGlzLnVzZVJhd1ZhbHVlVG9Fc2NhcGUgPSB1c2VSYXdWYWx1ZVRvRXNjYXBlICE9PSB1bmRlZmluZWQgPyB1c2VSYXdWYWx1ZVRvRXNjYXBlIDogZmFsc2U7XG5cbiAgICB0aGlzLnByZWZpeCA9IHByZWZpeCA/IHJlZ2V4RXNjYXBlKHByZWZpeCkgOiAne3snO1xuICAgIHRoaXMuc3VmZml4ID0gc3VmZml4ID8gcmVnZXhFc2NhcGUoc3VmZml4KSA6ICd9fSc7XG5cbiAgICB0aGlzLmZvcm1hdFNlcGFyYXRvciA9IGZvcm1hdFNlcGFyYXRvciB8fCAnLCc7XG5cbiAgICB0aGlzLnVuZXNjYXBlUHJlZml4ID0gdW5lc2NhcGVTdWZmaXggPyAnJyA6IHVuZXNjYXBlUHJlZml4ID8gcmVnZXhFc2NhcGUodW5lc2NhcGVQcmVmaXgpIDogJy0nO1xuICAgIHRoaXMudW5lc2NhcGVTdWZmaXggPSB0aGlzLnVuZXNjYXBlUHJlZml4XG4gICAgICA/ICcnXG4gICAgICA6IHVuZXNjYXBlU3VmZml4XG4gICAgICAgID8gcmVnZXhFc2NhcGUodW5lc2NhcGVTdWZmaXgpXG4gICAgICAgIDogJyc7XG5cbiAgICAvLyB0aGUgcGxhaW4gdGV4dHMgZXZlcnkgbWF0Y2ggb2YgdGhlIHJlZ2V4cHMgc3RhcnRzIHdpdGg6IGEgdGV4dCB3aXRob3V0IHRoZW0gaGFzIG5vIG1hdGNoXG4gICAgdGhpcy5wcmVmaXhUZXh0ID0gcHJlZml4IHx8ICd7eyc7XG4gICAgdGhpcy5uZXN0aW5nUHJlZml4VGV4dCA9IG5lc3RpbmdQcmVmaXggfHwgJyR0KCc7XG4gICAgdGhpcy5uZXN0aW5nUHJlZml4ID0gcmVnZXhFc2NhcGUobmVzdGluZ1ByZWZpeCB8fCAnJHQoJyk7XG4gICAgdGhpcy5uZXN0aW5nU3VmZml4ID0gcmVnZXhFc2NhcGUobmVzdGluZ1N1ZmZpeCB8fCAnKScpO1xuXG4gICAgdGhpcy5uZXN0aW5nT3B0aW9uc1NlcGFyYXRvciA9IG5lc3RpbmdPcHRpb25zU2VwYXJhdG9yIHx8ICcsJztcblxuICAgIHRoaXMubWF4UmVwbGFjZXMgPSBtYXhSZXBsYWNlcyB8fCAxMDAwO1xuXG4gICAgdGhpcy5hbHdheXNGb3JtYXQgPSBhbHdheXNGb3JtYXQgIT09IHVuZGVmaW5lZCA/IGFsd2F5c0Zvcm1hdCA6IGZhbHNlO1xuXG4gICAgLy8gdGhlIHJlZ2V4cFxuICAgIHRoaXMucmVzZXRSZWdFeHAoKTtcbiAgfVxuXG4gIHJlc2V0KCkge1xuICAgIGlmICh0aGlzLm9wdGlvbnMpIHRoaXMuaW5pdCh0aGlzLm9wdGlvbnMpO1xuICB9XG5cbiAgcmVzZXRSZWdFeHAoKSB7XG4gICAgY29uc3QgZ2V0T3JSZXNldFJlZ0V4cCA9IChleGlzdGluZ1JlZ0V4cCwgcGF0dGVybikgPT4ge1xuICAgICAgaWYgKGV4aXN0aW5nUmVnRXhwPy5zb3VyY2UgPT09IHBhdHRlcm4pIHtcbiAgICAgICAgZXhpc3RpbmdSZWdFeHAubGFzdEluZGV4ID0gMDtcbiAgICAgICAgcmV0dXJuIGV4aXN0aW5nUmVnRXhwO1xuICAgICAgfVxuICAgICAgcmV0dXJuIG5ldyBSZWdFeHAocGF0dGVybiwgJ2cnKTtcbiAgICB9O1xuXG4gICAgdGhpcy5yZWdleHAgPSBnZXRPclJlc2V0UmVnRXhwKHRoaXMucmVnZXhwLCBgJHt0aGlzLnByZWZpeH0oLis/KSR7dGhpcy5zdWZmaXh9YCk7XG4gICAgdGhpcy5yZWdleHBVbmVzY2FwZSA9IGdldE9yUmVzZXRSZWdFeHAoXG4gICAgICB0aGlzLnJlZ2V4cFVuZXNjYXBlLFxuICAgICAgYCR7dGhpcy5wcmVmaXh9JHt0aGlzLnVuZXNjYXBlUHJlZml4fSguKz8pJHt0aGlzLnVuZXNjYXBlU3VmZml4fSR7dGhpcy5zdWZmaXh9YCxcbiAgICApO1xuICAgIC8vIEV2ZXJ5IGFsdGVybmF0aXZlIHN0YXJ0cyB3aXRoIGEgZGlmZmVyZW50IGNoYXIgKHBsYWluIC8gXCIgLyAnIC8gXCIoXCIpLCBzbyB0aGVyZSBpc1xuICAgIC8vIG9ubHkgb25lIHdheSB0byBzcGxpdCB0aGUgaW5wdXQuIE92ZXJsYXBwaW5nIGFsdGVybmF0aXZlcyAoZS5nLiBgW14oKVwiJ10rYCBpbnNpZGVcbiAgICAvLyBgKj9gKSBiYWNrdHJhY2sgZXhwb25lbnRpYWxseSBvbiBhbiB1bmNsb3NlZCBgJHQoYCAoUmVEb1MpLlxuICAgIHRoaXMubmVzdGluZ1JlZ2V4cCA9IGdldE9yUmVzZXRSZWdFeHAoXG4gICAgICB0aGlzLm5lc3RpbmdSZWdleHAsXG4gICAgICBgJHt0aGlzLm5lc3RpbmdQcmVmaXh9KCg/OlteKClcIiddfFwiW15cIl0qXCJ8J1teJ10qJ3xcXFxcKCg/OlteKClcIiddfFwiW15cIl0qXCJ8J1teJ10qJykqXFxcXCkpKj8pJHt0aGlzLm5lc3RpbmdTdWZmaXh9YCxcbiAgICApO1xuICB9XG5cbiAgaW50ZXJwb2xhdGUoc3RyLCBkYXRhLCBsbmcsIG9wdGlvbnMsIGVzY2FwZSkge1xuICAgIGxldCBtYXRjaDtcbiAgICBsZXQgdmFsdWU7XG4gICAgbGV0IHJlcGxhY2VzO1xuICAgIGNvbnN0IG9yaWdpbmFsID0gc3RyO1xuXG4gICAgY29uc3QgZGVmYXVsdERhdGEgPVxuICAgICAgKHRoaXMub3B0aW9ucyAmJiB0aGlzLm9wdGlvbnMuaW50ZXJwb2xhdGlvbiAmJiB0aGlzLm9wdGlvbnMuaW50ZXJwb2xhdGlvbi5kZWZhdWx0VmFyaWFibGVzKSB8fFxuICAgICAge307XG5cbiAgICBjb25zdCBoYW5kbGVGb3JtYXQgPSAoa2V5KSA9PiB7XG4gICAgICBpZiAoIWtleS5pbmNsdWRlcyh0aGlzLmZvcm1hdFNlcGFyYXRvcikpIHtcbiAgICAgICAgY29uc3QgcGF0aCA9IGRlZXBGaW5kV2l0aERlZmF1bHRzKFxuICAgICAgICAgIGRhdGEsXG4gICAgICAgICAgZGVmYXVsdERhdGEsXG4gICAgICAgICAga2V5LFxuICAgICAgICAgIHRoaXMub3B0aW9ucy5rZXlTZXBhcmF0b3IsXG4gICAgICAgICAgdGhpcy5vcHRpb25zLmlnbm9yZUpTT05TdHJ1Y3R1cmUsXG4gICAgICAgICk7XG4gICAgICAgIHJldHVybiB0aGlzLmFsd2F5c0Zvcm1hdFxuICAgICAgICAgID8gdGhpcy5mb3JtYXQocGF0aCwgdW5kZWZpbmVkLCBsbmcsIHsgLi4ub3B0aW9ucywgLi4uZGF0YSwgaW50ZXJwb2xhdGlvbmtleToga2V5IH0pXG4gICAgICAgICAgOiBwYXRoO1xuICAgICAgfVxuXG4gICAgICBjb25zdCBwID0ga2V5LnNwbGl0KHRoaXMuZm9ybWF0U2VwYXJhdG9yKTtcbiAgICAgIGNvbnN0IGsgPSBwLnNoaWZ0KCkudHJpbSgpO1xuICAgICAgY29uc3QgZiA9IHAuam9pbih0aGlzLmZvcm1hdFNlcGFyYXRvcikudHJpbSgpO1xuXG4gICAgICByZXR1cm4gdGhpcy5mb3JtYXQoXG4gICAgICAgIGRlZXBGaW5kV2l0aERlZmF1bHRzKFxuICAgICAgICAgIGRhdGEsXG4gICAgICAgICAgZGVmYXVsdERhdGEsXG4gICAgICAgICAgayxcbiAgICAgICAgICB0aGlzLm9wdGlvbnMua2V5U2VwYXJhdG9yLFxuICAgICAgICAgIHRoaXMub3B0aW9ucy5pZ25vcmVKU09OU3RydWN0dXJlLFxuICAgICAgICApLFxuICAgICAgICBmLFxuICAgICAgICBsbmcsXG4gICAgICAgIHtcbiAgICAgICAgICAuLi5vcHRpb25zLFxuICAgICAgICAgIC4uLmRhdGEsXG4gICAgICAgICAgaW50ZXJwb2xhdGlvbmtleTogayxcbiAgICAgICAgfSxcbiAgICAgICk7XG4gICAgfTtcblxuICAgIHRoaXMucmVzZXRSZWdFeHAoKTtcblxuICAgIC8vIFNlY3VyaXR5IHdhcm5pbmc6IGEgYHt7LSB2YXJ9fWAgaW5zaWRlIGEgJHQoKSBuZXN0aW5nIG9wdGlvbnMgYmxvY2tcbiAgICAvLyAoaS5lLiAkdChrZXksIHsgLi4uIFwie3stIHZhcn19XCIgLi4uIH0pKSBpcyBpbnNlcnRlZCB1bmVzY2FwZWQsIHNvIGFuXG4gICAgLy8gYXR0YWNrZXItY29udHJvbGxlZCB2YWx1ZSB0aGF0IGNvbnRhaW5zIGBcImAgY2FuIGJyZWFrIG91dCBvZiB0aGUgSlNPTlxuICAgIC8vIHN0cmluZyBsaXRlcmFsIGFuZCBpbmplY3QgZXh0cmEgbmVzdGluZyBvcHRpb25zIChlLmcuIHJlZGlyZWN0IGxuZy9ucykuXG4gICAgLy8gQSBge3t2YXJ9fWAgdGhlcmUgaXMgZXNjYXBlZCBmb3IgSlNPTiBieSBuZXN0KCksIHdoYXRldmVyIGVzY2FwZVZhbHVlIGlzLlxuICAgIC8vIFNlZSB0aGUgQ0hBTkdFTE9HICgyNi4wLjYgYW5kIGxhdGVyKSBhbmQgdGhlIHNlY3VyaXR5IGRvY3MuXG4gICAgLy8gT25seSB3aXRoIGRlYnVnLCB3aGVyZSB3YXJuKCkgd3JpdGVzOiB0aGUgcmVnZXhwIGlzIHF1YWRyYXRpYyBvbiBhIGxvbmcgYCR0KCR0KCR0KGAgdGV4dCxcbiAgICAvLyBhbmQgdCgpIGludGVycG9sYXRlcyBhIG1pc3Npbmcga2V5LCB3aGljaCBtYXkgY29tZSBmcm9tIGEgcmVxdWVzdC5cbiAgICBpZiAodGhpcy5sb2dnZXIuZGVidWcgJiYgdHlwZW9mIHN0ciA9PT0gJ3N0cmluZycgJiYgL1xcJHRcXChbXildKlxce1tefV0qXFx7XFx7LS8udGVzdChzdHIpKSB7XG4gICAgICB0aGlzLmxvZ2dlci53YXJuKFxuICAgICAgICAnbmVzdGluZyBvcHRpb25zIHN0cmluZyBjb250YWlucyBhIHZhcmlhYmxlIGluc2VydGVkIHVuZXNjYXBlZCB3aXRoIHt7LSB9fTogJyArXG4gICAgICAgICAgJ2lmIGl0cyB2YWx1ZSBpcyBhdHRhY2tlci1jb250cm9sbGVkIGl0IGNhbiBpbmplY3QgYWRkaXRpb25hbCBuZXN0aW5nIG9wdGlvbnMgJyArXG4gICAgICAgICAgJyhlLmcuIHJlZGlyZWN0IGxuZy9ucykuIFVzZSB7e3Zhcn19IHRoZXJlLCB3aGljaCBpcyBlc2NhcGVkIGZvciB0aGUgb3B0aW9ucywgb3IgJyArXG4gICAgICAgICAgJ3Nhbml0aXNlIHVudHJ1c3RlZCBpbnB1dCBiZWZvcmUgcGFzc2luZyBpdCB0byB0KCkuJyxcbiAgICAgICk7XG4gICAgfVxuXG4gICAgY29uc3QgbWlzc2luZ0ludGVycG9sYXRpb25IYW5kbGVyID1cbiAgICAgIG9wdGlvbnM/Lm1pc3NpbmdJbnRlcnBvbGF0aW9uSGFuZGxlciB8fCB0aGlzLm9wdGlvbnMubWlzc2luZ0ludGVycG9sYXRpb25IYW5kbGVyO1xuXG4gICAgY29uc3Qgc2tpcE9uVmFyaWFibGVzID1cbiAgICAgIG9wdGlvbnM/LmludGVycG9sYXRpb24/LnNraXBPblZhcmlhYmxlcyAhPT0gdW5kZWZpbmVkXG4gICAgICAgID8gb3B0aW9ucy5pbnRlcnBvbGF0aW9uLnNraXBPblZhcmlhYmxlc1xuICAgICAgICA6IHRoaXMub3B0aW9ucy5pbnRlcnBvbGF0aW9uLnNraXBPblZhcmlhYmxlcztcblxuICAgIC8vIG5vIHBsYWNlaG9sZGVyIGF0IGFsbDogbmVpdGhlciByZWdleHAgY2FuIG1hdGNoXG4gICAgaWYgKGlzU3RyaW5nKHN0cikgJiYgIXN0ci5pbmNsdWRlcyh0aGlzLnByZWZpeFRleHQpKSByZXR1cm4gc3RyO1xuXG4gICAgaWYgKCFlc2NhcGUpIHtcbiAgICAgIGVzY2FwZSA9ICh2YWwpID0+ICh0aGlzLmVzY2FwZVZhbHVlID8gdGhpcy5lc2NhcGUodmFsKSA6IHZhbCk7XG4gICAgICAvLyBUaGUgYHsgLi4uIH1gIG9wdGlvbnMgb2YgYSBgJHQoa2V5LCB7IC4uLiB9KWAgYXJlIGxlZnQgZm9yIG5lc3QoKSwgd2hpY2ggZmlsbHMgdGhlbSBpblxuICAgICAgLy8gZXNjYXBlZCBmb3IgSlNPTi4gRXNjYXBlZCBmb3IgSFRNTCBoZXJlLCBhIHZhbHVlIHdhcyBlc2NhcGVkIGFnYWluIGJ5IHRoZSBuZXN0ZWQgdCgpLlxuICAgICAgaWYgKGlzU3RyaW5nKHN0cikgJiYgc3RyLmluY2x1ZGVzKHRoaXMubmVzdGluZ1ByZWZpeFRleHQpKSB7XG4gICAgICAgIGNvbnN0IG5lc3RpbmdSZWdleHAgPSBuZXcgUmVnRXhwKHRoaXMubmVzdGluZ1JlZ2V4cCk7XG4gICAgICAgIGNvbnN0IG9wdGlvbnNSZWdleHAgPSBuZXcgUmVnRXhwKGAke3JlZ2V4RXNjYXBlKHRoaXMubmVzdGluZ09wdGlvbnNTZXBhcmF0b3IpfVsgXSp7YCk7XG4gICAgICAgIGxldCBvdXQgPSAnJztcbiAgICAgICAgbGV0IGxhc3RFbmQgPSAwO1xuICAgICAgICBsZXQgbmVzdGluZztcbiAgICAgICAgd2hpbGUgKChuZXN0aW5nID0gbmVzdGluZ1JlZ2V4cC5leGVjKHN0cikpKSB7XG4gICAgICAgICAgY29uc3QgaW5uZXIgPSBuZXN0aW5nLmluZGV4ICsgdGhpcy5uZXN0aW5nUHJlZml4VGV4dC5sZW5ndGg7XG4gICAgICAgICAgY29uc3Qgb3B0cyA9IG9wdGlvbnNSZWdleHAuZXhlYyhuZXN0aW5nWzFdKTtcbiAgICAgICAgICBjb25zdCBzdGFydCA9IG9wdHMgPyBpbm5lciArIG9wdHMuaW5kZXggKyBvcHRzWzBdLmxlbmd0aCAtIDEgOiAtMTtcbiAgICAgICAgICAvLyBuZXN0KCkgdGFrZXMgdGhlIG9wdGlvbnMgdXAgdG8gdGhlIGxhc3QgYH1gIChmb3JtYXR0ZXJzIG1heSBmb2xsb3cpXG4gICAgICAgICAgY29uc3QgZW5kID0gaW5uZXIgKyBuZXN0aW5nWzFdLmxhc3RJbmRleE9mKCd9JykgKyAxO1xuICAgICAgICAgIC8vIGAkdChrZXksIHt7LSBvcHRpb25zfX0pYDogdGhlIG9wdGlvbnMgYXJlIGEgdmFyaWFibGUsIGZpbGxlZCBpbiBoZXJlXG4gICAgICAgICAgaWYgKHN0YXJ0ICE9PSAtMSAmJiBlbmQgPiBzdGFydCAmJiAhc3RyLnN0YXJ0c1dpdGgodGhpcy5wcmVmaXhUZXh0LCBzdGFydCkpIHtcbiAgICAgICAgICAgIG91dCArPVxuICAgICAgICAgICAgICB0aGlzLmludGVycG9sYXRlKHN0ci5zbGljZShsYXN0RW5kLCBzdGFydCksIGRhdGEsIGxuZywgb3B0aW9ucywgZXNjYXBlKSArXG4gICAgICAgICAgICAgIHN0ci5zbGljZShzdGFydCwgZW5kKTtcbiAgICAgICAgICAgIGxhc3RFbmQgPSBlbmQ7XG4gICAgICAgICAgfVxuICAgICAgICB9XG4gICAgICAgIGlmIChsYXN0RW5kKSByZXR1cm4gb3V0ICsgdGhpcy5pbnRlcnBvbGF0ZShzdHIuc2xpY2UobGFzdEVuZCksIGRhdGEsIGxuZywgb3B0aW9ucywgZXNjYXBlKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICBjb25zdCB0b2RvcyA9IFtcbiAgICAgIHtcbiAgICAgICAgLy8gdW5lc2NhcGUgaWYgaGFzIHVuZXNjYXBlUHJlZml4L1N1ZmZpeFxuICAgICAgICByZWdleDogdGhpcy5yZWdleHBVbmVzY2FwZSxcbiAgICAgICAgc2FmZVZhbHVlOiAodmFsKSA9PiB2YWwsXG4gICAgICB9LFxuICAgICAge1xuICAgICAgICAvLyByZWd1bGFyIGVzY2FwZSBvbiBkZW1hbmRcbiAgICAgICAgcmVnZXg6IHRoaXMucmVnZXhwLFxuICAgICAgICBzYWZlVmFsdWU6IGVzY2FwZSxcbiAgICAgIH0sXG4gICAgXTtcbiAgICAvLyBza2lwT25WYXJpYWJsZXM6IHRoZSBlc2NhcGUgcGFzcyBza2lwcyB0aGUgdW5lc2NhcGVkIHZhbHVlcywgb2Zmc2V0IGJ5IGl0cyBvd24gZWRpdHMuXG4gICAgY29uc3QgdW5lc2NhcGVkVmFsdWVzID0gW107XG4gICAgbGV0IHNoaWZ0ID0gMDtcbiAgICB0b2Rvcy5mb3JFYWNoKCh0b2RvKSA9PiB7XG4gICAgICByZXBsYWNlcyA9IDA7XG4gICAgICB3aGlsZSAoKG1hdGNoID0gdG9kby5yZWdleC5leGVjKHN0cikpKSB7XG4gICAgICAgIGNvbnN0IGF0ID0gbWF0Y2guaW5kZXggLSBzaGlmdDtcbiAgICAgICAgY29uc3Qgd3JpdHRlbiA9IHVuZXNjYXBlZFZhbHVlcy5maW5kKChbc3RhcnQsIGVuZF0pID0+IGF0ID49IHN0YXJ0ICYmIGF0IDwgZW5kKTtcbiAgICAgICAgaWYgKHdyaXR0ZW4pIHtcbiAgICAgICAgICB0b2RvLnJlZ2V4Lmxhc3RJbmRleCA9IHdyaXR0ZW5bMV0gKyBzaGlmdDtcbiAgICAgICAgICBjb250aW51ZTtcbiAgICAgICAgfVxuICAgICAgICBjb25zdCBtYXRjaGVkVmFyID0gbWF0Y2hbMV0udHJpbSgpO1xuICAgICAgICBjb25zdCBtYXRjaEVuZCA9IHRvZG8ucmVnZXgubGFzdEluZGV4O1xuICAgICAgICB2YWx1ZSA9IGhhbmRsZUZvcm1hdChtYXRjaGVkVmFyKTtcbiAgICAgICAgLy8gYSBmb3JtYXR0ZXIgb3IgaGFuZGxlciB0aGF0IGNhbGxzIHQoKSByZXNldHMgdGhlIHNoYXJlZCByZWdleHBzOiBzY2FuIG9uIGFmdGVyIHRoaXMgbWF0Y2hcbiAgICAgICAgdG9kby5yZWdleC5sYXN0SW5kZXggPSBtYXRjaEVuZDtcbiAgICAgICAgaWYgKHZhbHVlID09PSB1bmRlZmluZWQpIHtcbiAgICAgICAgICBpZiAodHlwZW9mIG1pc3NpbmdJbnRlcnBvbGF0aW9uSGFuZGxlciA9PT0gJ2Z1bmN0aW9uJykge1xuICAgICAgICAgICAgY29uc3QgdGVtcCA9IG1pc3NpbmdJbnRlcnBvbGF0aW9uSGFuZGxlcihzdHIsIG1hdGNoLCBvcHRpb25zKTtcbiAgICAgICAgICAgIHRvZG8ucmVnZXgubGFzdEluZGV4ID0gbWF0Y2hFbmQ7XG4gICAgICAgICAgICB2YWx1ZSA9IGlzU3RyaW5nKHRlbXApID8gdGVtcCA6ICcnO1xuICAgICAgICAgIH0gZWxzZSBpZiAoXG4gICAgICAgICAgICBvcHRpb25zICYmXG4gICAgICAgICAgICBPYmplY3QucHJvdG90eXBlLmhhc093blByb3BlcnR5LmNhbGwoXG4gICAgICAgICAgICAgIG9wdGlvbnMsXG4gICAgICAgICAgICAgIG1hdGNoZWRWYXIuc3BsaXQodGhpcy5mb3JtYXRTZXBhcmF0b3IpWzBdLnRyaW0oKSxcbiAgICAgICAgICAgIClcbiAgICAgICAgICApIHtcbiAgICAgICAgICAgIHZhbHVlID0gJyc7IC8vIHVuZGVmaW5lZCBiZWNvbWVzIGVtcHR5IHN0cmluZ1xuICAgICAgICAgIH0gZWxzZSBpZiAoc2tpcE9uVmFyaWFibGVzKSB7XG4gICAgICAgICAgICAvLyBrZXllZCBieSB0aGUgcGxhY2Vob2xkZXIgdGV4dDogYm90aCBwYXNzZXMgc2VlIGFuIHVuZXNjYXBlZCBge3stIHZhcn19YC5cbiAgICAgICAgICAgIC8vIENoZWNrZWQgaGVyZSB0b28sIHNvIGEgY2FsbCB3aXRob3V0IGRlYnVnIGRvZXMgbm90IGJ1aWxkIHRoZSBzdHJpbmdzLlxuICAgICAgICAgICAgaWYgKHRoaXMubG9nZ2VyLmRlYnVnKSB7XG4gICAgICAgICAgICAgIHRoaXMubG9nZ2VyLm9uY2UoXG4gICAgICAgICAgICAgICAgYCR7b3JpZ2luYWx9XFx1MDAwMCR7bWF0Y2hbMF19YCxcbiAgICAgICAgICAgICAgICAnd2FybicsXG4gICAgICAgICAgICAgICAgYG1pc3NlZCB0byBwYXNzIGluIHZhcmlhYmxlICR7bWF0Y2hlZFZhcn0gZm9yIGludGVycG9sYXRpbmcgJHtvcmlnaW5hbH1gLFxuICAgICAgICAgICAgICApO1xuICAgICAgICAgICAgfVxuICAgICAgICAgICAgdmFsdWUgPSBtYXRjaFswXTtcbiAgICAgICAgICAgIGNvbnRpbnVlOyAvLyB0aGlzIG1ha2VzIHN1cmUgaXQgY29udGludWVzIHRvIGRldGVjdCBvdGhlcnNcbiAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgdGhpcy5sb2dnZXIud2FybihgbWlzc2VkIHRvIHBhc3MgaW4gdmFyaWFibGUgJHttYXRjaGVkVmFyfSBmb3IgaW50ZXJwb2xhdGluZyAke3N0cn1gKTtcbiAgICAgICAgICAgIHZhbHVlID0gJyc7XG4gICAgICAgICAgfVxuICAgICAgICB9IGVsc2UgaWYgKCFpc1N0cmluZyh2YWx1ZSkgJiYgIXRoaXMudXNlUmF3VmFsdWVUb0VzY2FwZSkge1xuICAgICAgICAgIHZhbHVlID0gbWFrZVN0cmluZyh2YWx1ZSk7XG4gICAgICAgIH1cbiAgICAgICAgLy8gbWFrZVN0cmluZzogd2l0aCB1c2VSYXdWYWx1ZVRvRXNjYXBlLCBge3stIHZhcn19YCBhbmQgZXNjYXBlVmFsdWU6IGZhbHNlIHBhc3MgdGhlIHJhdyB2YWx1ZS5cbiAgICAgICAgY29uc3Qgc2FmZVZhbHVlID0gbWFrZVN0cmluZyh0b2RvLnNhZmVWYWx1ZSh2YWx1ZSkpO1xuICAgICAgICAvLyBTbGljZWQgaW4gYXQgbWF0Y2guaW5kZXg6IFN0cmluZy5yZXBsYWNlIG1heSBoaXQgYSBjb3B5IGluc2lkZSBhbiBlYXJsaWVyIHZhbHVlLlxuICAgICAgICBzdHIgPSBzdHIuc2xpY2UoMCwgbWF0Y2guaW5kZXgpICsgc2FmZVZhbHVlICsgc3RyLnNsaWNlKG1hdGNoLmluZGV4ICsgbWF0Y2hbMF0ubGVuZ3RoKTtcbiAgICAgICAgaWYgKHNraXBPblZhcmlhYmxlcykge1xuICAgICAgICAgIGlmICh0b2RvLnJlZ2V4ID09PSB0aGlzLnJlZ2V4cFVuZXNjYXBlKSB7XG4gICAgICAgICAgICB1bmVzY2FwZWRWYWx1ZXMucHVzaChbbWF0Y2guaW5kZXgsIG1hdGNoLmluZGV4ICsgc2FmZVZhbHVlLmxlbmd0aF0pO1xuICAgICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICBzaGlmdCArPSBzYWZlVmFsdWUubGVuZ3RoIC0gbWF0Y2hbMF0ubGVuZ3RoO1xuICAgICAgICAgIH1cbiAgICAgICAgICAvLyBmcm9tIG1hdGNoRW5kLCBub3QgZnJvbSBsYXN0SW5kZXg6IGEgdmFsdWUncyB0b1N0cmluZyBvciBhbiBlc2NhcGUgZnVuY3Rpb24gdGhhdCBjYWxsc1xuICAgICAgICAgIC8vIHQoKSByZXNldHMgdGhlIHNoYXJlZCByZWdleHBzIHRvb1xuICAgICAgICAgIHRvZG8ucmVnZXgubGFzdEluZGV4ID0gbWF0Y2hFbmQgKyBzYWZlVmFsdWUubGVuZ3RoIC0gbWF0Y2hbMF0ubGVuZ3RoO1xuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIHRvZG8ucmVnZXgubGFzdEluZGV4ID0gMDtcbiAgICAgICAgfVxuICAgICAgICByZXBsYWNlcysrO1xuICAgICAgICBpZiAocmVwbGFjZXMgPj0gdGhpcy5tYXhSZXBsYWNlcykge1xuICAgICAgICAgIGJyZWFrO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfSk7XG4gICAgcmV0dXJuIHN0cjtcbiAgfVxuXG4gIG5lc3Qoc3RyLCBmYywgb3B0aW9ucyA9IHt9KSB7XG4gICAgbGV0IG1hdGNoO1xuICAgIGxldCB2YWx1ZTtcblxuICAgIGxldCBjbG9uZWRPcHRpb25zO1xuXG4gICAgLy8gaWYgdmFsdWUgaXMgc29tZXRoaW5nIGxpa2UgXCJteUtleVwiOiBcImxvcmVtICQoYW5vdGhlcktleSwgeyBcImNvdW50XCI6IHt7YVZhbHVlSW5PcHRpb25zfX0gfSlcIlxuICAgIGNvbnN0IGhhbmRsZUhhc09wdGlvbnMgPSAoa2V5LCBpbmhlcml0ZWRPcHRpb25zKSA9PiB7XG4gICAgICBjb25zdCBzZXAgPSB0aGlzLm5lc3RpbmdPcHRpb25zU2VwYXJhdG9yO1xuICAgICAgaWYgKCFrZXkuaW5jbHVkZXMoc2VwKSkgcmV0dXJuIGtleTtcblxuICAgICAgY29uc3QgYyA9IGtleS5zcGxpdChuZXcgUmVnRXhwKGAke3JlZ2V4RXNjYXBlKHNlcCl9WyBdKntgKSk7XG5cbiAgICAgIGNvbnN0IHRlbXBsYXRlID0gYHske2NbMV19YDtcbiAgICAgIGtleSA9IGNbMF07XG4gICAgICBsZXQgb3B0aW9uc1N0cmluZztcbiAgICAgIC8vIGludGVycG9sYXRlKCkgbGVmdCB0aGUgdmFyaWFibGVzIGluIHRoZSBvcHRpb25zIHRvIHRoaXM6IGVzY2FwZWQgZm9yIEpTT04sIGEgdmFsdWUgaXNcbiAgICAgIC8vIHBhc3NlZCBvbiB1bmNoYW5nZWQsIGFuZCB0aGUgbmVzdGVkIHQoKSBlc2NhcGVzIGl0IG9uY2UsIGFzIGEgZGlyZWN0IHQoKSBjYWxsIGRvZXNcbiAgICAgIGNvbnN0IHBhcnNlID0gKGVzY2FwZSkgPT4ge1xuICAgICAgICBvcHRpb25zU3RyaW5nID0gdGhpcy5pbnRlcnBvbGF0ZSh0ZW1wbGF0ZSwgaW5oZXJpdGVkT3B0aW9ucywgb3B0aW9ucy5sbmcsIG9wdGlvbnMsIGVzY2FwZSk7XG4gICAgICAgIGNvbnN0IG1hdGNoZWRTaW5nbGVRdW90ZXMgPSBvcHRpb25zU3RyaW5nLm1hdGNoKC8nL2cpO1xuICAgICAgICBjb25zdCBtYXRjaGVkRG91YmxlUXVvdGVzID0gb3B0aW9uc1N0cmluZy5tYXRjaCgvXCIvZyk7XG4gICAgICAgIGlmIChcbiAgICAgICAgICAoKG1hdGNoZWRTaW5nbGVRdW90ZXM/Lmxlbmd0aCA/PyAwKSAlIDIgPT09IDAgJiYgIW1hdGNoZWREb3VibGVRdW90ZXMpIHx8XG4gICAgICAgICAgKG1hdGNoZWREb3VibGVRdW90ZXM/Lmxlbmd0aCA/PyAwKSAlIDIgIT09IDBcbiAgICAgICAgKSB7XG4gICAgICAgICAgb3B0aW9uc1N0cmluZyA9IG9wdGlvbnNTdHJpbmcucmVwbGFjZSgvJy9nLCAnXCInKTtcbiAgICAgICAgfVxuICAgICAgICByZXR1cm4gSlNPTi5wYXJzZShvcHRpb25zU3RyaW5nKTtcbiAgICAgIH07XG5cbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbnN0IHBhcnNlZCA9IHBhcnNlKGVzY2FwZU5lc3RpbmdPcHRpb25zVmFsdWUpO1xuICAgICAgICAvLyB0aGUgbmVzdGVkIHQoKSBkb2VzIG5vdCBpbnRlcnBvbGF0ZSB0aGVzZSBhZ2FpbjogdGhlaXIgdmFsdWVzIGFyZSBlc2NhcGVkIGhlcmVcbiAgICAgICAgY29uc3QgdmVyYmF0aW0gPSB0aGlzLmVzY2FwZVZhbHVlXG4gICAgICAgICAgPyBPYmplY3Qua2V5cyhwYXJzZWQpLmZpbHRlcigoaykgPT4gay5zdGFydHNXaXRoKCdkZWZhdWx0VmFsdWUnKSB8fCBrID09PSAnam9pbkFycmF5cycpXG4gICAgICAgICAgOiBbXTtcbiAgICAgICAgaWYgKHZlcmJhdGltLmxlbmd0aCkge1xuICAgICAgICAgIGNvbnN0IGVzY2FwZWQgPSBwYXJzZSgodmFsKSA9PiBlc2NhcGVOZXN0aW5nT3B0aW9uc1ZhbHVlKHRoaXMuZXNjYXBlKHZhbCkpKTtcbiAgICAgICAgICB2ZXJiYXRpbS5mb3JFYWNoKChrKSA9PiB7XG4gICAgICAgICAgICBwYXJzZWRba10gPSBlc2NhcGVkW2tdO1xuICAgICAgICAgIH0pO1xuICAgICAgICB9XG5cbiAgICAgICAgY2xvbmVkT3B0aW9ucyA9IGluaGVyaXRlZE9wdGlvbnMgPyB7IC4uLmluaGVyaXRlZE9wdGlvbnMsIC4uLnBhcnNlZCB9IDogcGFyc2VkO1xuICAgICAgfSBjYXRjaCAoZSkge1xuICAgICAgICB0aGlzLmxvZ2dlci53YXJuKGBmYWlsZWQgcGFyc2luZyBvcHRpb25zIHN0cmluZyBpbiBuZXN0aW5nIGZvciBrZXkgJHtrZXl9YCwgZSk7XG4gICAgICAgIHJldHVybiBgJHtrZXl9JHtzZXB9JHtvcHRpb25zU3RyaW5nfWA7XG4gICAgICB9XG5cbiAgICAgIC8vIGFzc2VydCB3ZSBkbyBub3QgZ2V0IGEgZW5kbGVzcyBsb29wIG9uIGludGVycG9sYXRpbmcgZGVmYXVsdFZhbHVlIGFnYWluIGFuZCBhZ2FpblxuICAgICAgaWYgKGNsb25lZE9wdGlvbnMuZGVmYXVsdFZhbHVlICYmIGNsb25lZE9wdGlvbnMuZGVmYXVsdFZhbHVlLmluY2x1ZGVzKHRoaXMucHJlZml4KSlcbiAgICAgICAgZGVsZXRlIGNsb25lZE9wdGlvbnMuZGVmYXVsdFZhbHVlO1xuICAgICAgcmV0dXJuIGtleTtcbiAgICB9O1xuXG4gICAgLy8gbm90aGluZyB0byBuZXN0ICh0aGUgY29tbW9uIGNhc2UpOiBubyBjb3B5IG9mIHRoZSByZWdleHAgdG8gc2NhbiB3aXRoXG4gICAgaWYgKGlzU3RyaW5nKHN0cikgJiYgIXN0ci5pbmNsdWRlcyh0aGlzLm5lc3RpbmdQcmVmaXhUZXh0KSkgcmV0dXJuIHN0cjtcblxuICAgIC8vIE9uZSBwYXNzIG92ZXIgdGhlIG9yaWdpbmFsIHN0ciB3aXRoIGFuIG93biBjb3B5IG9mIHRoZSByZWdleHAuIFRoZSBuZXN0ZWQgbG9va3Vwc1xuICAgIC8vIChmYykgcmVzZXQgdGhlIHNoYXJlZCBuZXN0aW5nUmVnZXhwLCBzbyB0aGUgbG9vcCB1c2VkIHRvIHJlc2NhbiBmcm9tIDAgYWZ0ZXIgZXZlcnlcbiAgICAvLyBtYXRjaDogcXVhZHJhdGljLCBhbmQgaXQgbmVzdGVkIGFnYWluIGFueSBgJHQoLi4uKWAgaW5zaWRlIGEgcmVzb2x2ZWQgdmFsdWUgKGUuZy4gYVxuICAgIC8vIHZhcmlhYmxlIHRoZSBuZXN0ZWQgbG9va3VwIGtlcHQgbGl0ZXJhbCB1bmRlciBza2lwT25WYXJpYWJsZXMpLlxuICAgIGNvbnN0IG5lc3RpbmdSZWdleHAgPSBuZXcgUmVnRXhwKHRoaXMubmVzdGluZ1JlZ2V4cCk7XG4gICAgbGV0IG91dCA9ICcnO1xuICAgIGxldCBsYXN0RW5kID0gMDtcbiAgICB3aGlsZSAoKG1hdGNoID0gbmVzdGluZ1JlZ2V4cC5leGVjKHN0cikpKSB7XG4gICAgICBsZXQgZm9ybWF0dGVycyA9IFtdO1xuXG4gICAgICBjbG9uZWRPcHRpb25zID0geyAuLi5vcHRpb25zIH07XG4gICAgICBjbG9uZWRPcHRpb25zID1cbiAgICAgICAgY2xvbmVkT3B0aW9ucy5yZXBsYWNlICYmICFpc1N0cmluZyhjbG9uZWRPcHRpb25zLnJlcGxhY2UpXG4gICAgICAgICAgPyBjbG9uZWRPcHRpb25zLnJlcGxhY2VcbiAgICAgICAgICA6IGNsb25lZE9wdGlvbnM7XG4gICAgICBjbG9uZWRPcHRpb25zLmFwcGx5UG9zdFByb2Nlc3NvciA9IGZhbHNlOyAvLyBhdm9pZCBwb3N0IHByb2Nlc3Npbmcgb24gbmVzdGVkIGxvb2t1cFxuICAgICAgZGVsZXRlIGNsb25lZE9wdGlvbnMuZGVmYXVsdFZhbHVlOyAvLyBhc3NlcnQgd2UgZG8gbm90IGdldCBhIGVuZGxlc3MgbG9vcCBvbiBpbnRlcnBvbGF0aW5nIGRlZmF1bHRWYWx1ZSBhZ2FpbiBhbmQgYWdhaW5cblxuICAgICAgLyoqXG4gICAgICAgKiBJZiB0aGVyZSBpcyBtb3JlIHRoYW4gb25lIHBhcmFtZXRlciAoY29udGFpbnMgdGhlIGZvcm1hdCBzZXBhcmF0b3IpLiBFLmcuOlxuICAgICAgICogICAtIHQoYSwgYilcbiAgICAgICAqICAgLSB0KGEsIGIsIGMpXG4gICAgICAgKlxuICAgICAgICogQW5kIHRob3NlIHBhcmFtZXRlcnMgYXJlIG5vdCBkeW5hbWljIHZhbHVlcyAocGFyYW1ldGVycyBkbyBub3QgaW5jbHVkZSBjdXJseSBicmFjZXMpLiBFLmcuOlxuICAgICAgICogICAtIE5vdCB0KGEsIHsgXCJrZXlcIjogXCJ7e3ZhcmlhYmxlfX1cIiB9KVxuICAgICAgICogICAtIE5vdCB0KGEsIGIsIHtcImtleUFcIjogXCJ2YWx1ZUFcIiwgXCJrZXlCXCI6IFwidmFsdWVCXCJ9KVxuICAgICAgICpcbiAgICAgICAqIFNpbmNlIHYyNS4zLjAgYWxzbyB0aGlzIGlzIHBvc3NpYmxlOiBodHRwczovL2dpdGh1Yi5jb20vaTE4bmV4dC9pMThuZXh0L3B1bGwvMjMyNVxuICAgICAgICovXG4gICAgICBjb25zdCBrZXlFbmRJbmRleCA9IC97Lip9L3MudGVzdChtYXRjaFsxXSlcbiAgICAgICAgPyBtYXRjaFsxXS5sYXN0SW5kZXhPZignfScpICsgMVxuICAgICAgICA6IG1hdGNoWzFdLmluZGV4T2YodGhpcy5mb3JtYXRTZXBhcmF0b3IpO1xuICAgICAgaWYgKGtleUVuZEluZGV4ICE9PSAtMSkge1xuICAgICAgICAvLyBhIHNlcGFyYXRvciBpbnNpZGUgYSBmb3JtYXQncyBvcHRpb25zIHN0YXlzOiAkdChrZXksIGpvaW4oc2VwYXJhdG9yOiAnLCAnKSlcbiAgICAgICAgZm9ybWF0dGVycyA9IHNwbGl0Rm9ybWF0cyhtYXRjaFsxXS5zbGljZShrZXlFbmRJbmRleCksIHRoaXMuZm9ybWF0U2VwYXJhdG9yKVxuICAgICAgICAgIC5tYXAoKGVsZW0pID0+IGVsZW0udHJpbSgpKVxuICAgICAgICAgIC5maWx0ZXIoQm9vbGVhbik7XG4gICAgICAgIG1hdGNoWzFdID0gbWF0Y2hbMV0uc2xpY2UoMCwga2V5RW5kSW5kZXgpO1xuICAgICAgfVxuXG4gICAgICB2YWx1ZSA9IGZjKGhhbmRsZUhhc09wdGlvbnMuY2FsbCh0aGlzLCBtYXRjaFsxXS50cmltKCksIGNsb25lZE9wdGlvbnMpLCBjbG9uZWRPcHRpb25zKTtcblxuICAgICAgLy8gaXMgb25seSB0aGUgbmVzdGluZyBrZXkgKGtleTEgPSAnJChrZXkyKScpIHJldHVybiB0aGUgdmFsdWUgd2l0aG91dCBzdHJpbmdpZnlcbiAgICAgIGlmICh2YWx1ZSAmJiBtYXRjaFswXSA9PT0gc3RyICYmICFpc1N0cmluZyh2YWx1ZSkpIHJldHVybiB2YWx1ZTtcblxuICAgICAgLy8gbm8gc3RyaW5nIHRvIGluY2x1ZGUgb3IgZW1wdHlcbiAgICAgIGlmICghaXNTdHJpbmcodmFsdWUpKSB2YWx1ZSA9IG1ha2VTdHJpbmcodmFsdWUpO1xuICAgICAgaWYgKCF2YWx1ZSkge1xuICAgICAgICB0aGlzLmxvZ2dlci53YXJuKGBtaXNzZWQgdG8gcmVzb2x2ZSAke21hdGNoWzFdfSBmb3IgbmVzdGluZyAke3N0cn1gKTtcbiAgICAgICAgdmFsdWUgPSAnJztcbiAgICAgIH1cblxuICAgICAgaWYgKGZvcm1hdHRlcnMubGVuZ3RoKSB7XG4gICAgICAgIHZhbHVlID0gZm9ybWF0dGVycy5yZWR1Y2UoXG4gICAgICAgICAgKHYsIGYpID0+XG4gICAgICAgICAgICB0aGlzLmZvcm1hdCh2LCBmLCBvcHRpb25zLmxuZywgeyAuLi5vcHRpb25zLCBpbnRlcnBvbGF0aW9ua2V5OiBtYXRjaFsxXS50cmltKCkgfSksXG4gICAgICAgICAgdmFsdWUudHJpbSgpLFxuICAgICAgICApO1xuICAgICAgfVxuXG4gICAgICAvLyBOZXN0ZWQga2V5cyBzaG91bGQgbm90IGJlIGVzY2FwZWQgYnkgZGVmYXVsdCAjODU0XG4gICAgICAvLyBTbGljZWQgaW4sIG5vdCBTdHJpbmcucmVwbGFjZSwgc28gYCQmYCwgYCQnYCwgXCIkYFwiIGFuZCBgJCRgIGluIHRoZSB2YWx1ZSBzdGF5IGxpdGVyYWwuXG4gICAgICAvLyBtYWtlU3RyaW5nOiBhIGZvcm1hdHRlciBpbiB0aGUgbmVzdGluZyBjaGFpbiBtYXkgaGF2ZSByZXR1cm5lZCBhIG5vbi1zdHJpbmcuXG4gICAgICBvdXQgKz0gc3RyLnNsaWNlKGxhc3RFbmQsIG1hdGNoLmluZGV4KSArIG1ha2VTdHJpbmcodmFsdWUpO1xuICAgICAgbGFzdEVuZCA9IG5lc3RpbmdSZWdleHAubGFzdEluZGV4O1xuICAgICAgdGhpcy5yZWdleHAubGFzdEluZGV4ID0gMDtcbiAgICB9XG4gICAgLy8gbm8gbWF0Y2g6IHN0ciB1bnRvdWNoZWQgKGl0IG1heSBiZSBhIG5vbi1zdHJpbmcpXG4gICAgcmV0dXJuIGxhc3RFbmQgPyBvdXQgKyBzdHIuc2xpY2UobGFzdEVuZCkgOiBzdHI7XG4gIH1cbn1cblxuZXhwb3J0IGRlZmF1bHQgSW50ZXJwb2xhdG9yO1xuIiwiaW1wb3J0IGJhc2VMb2dnZXIgZnJvbSAnLi9sb2dnZXIuanMnO1xuaW1wb3J0IHsgZ2V0Q2xlYW5lZENvZGUsIHNwbGl0Rm9ybWF0cyB9IGZyb20gJy4vdXRpbHMuanMnO1xuXG5jb25zdCBwYXJzZUZvcm1hdFN0ciA9IChmb3JtYXRTdHIpID0+IHtcbiAgY29uc3QgdHJpbW1lZCA9IGZvcm1hdFN0ci50cmltKCk7XG4gIGxldCBmb3JtYXROYW1lID0gdHJpbW1lZC50b0xvd2VyQ2FzZSgpO1xuICBjb25zdCBmb3JtYXRPcHRpb25zID0ge307XG4gIGNvbnN0IG9wZW5JZHggPSB0cmltbWVkLmluZGV4T2YoJygnKTtcbiAgaWYgKG9wZW5JZHggPiAtMSkge1xuICAgIGZvcm1hdE5hbWUgPSB0cmltbWVkLnNsaWNlKDAsIG9wZW5JZHgpLnRvTG93ZXJDYXNlKCkudHJpbSgpO1xuXG4gICAgY29uc3QgY2xvc2VJZHggPSB0cmltbWVkLmxhc3RJbmRleE9mKCcpJyk7XG4gICAgY29uc3Qgb3B0U3RyID1cbiAgICAgIGNsb3NlSWR4ID4gb3BlbklkeCA/IHRyaW1tZWQuc2xpY2Uob3BlbklkeCArIDEsIGNsb3NlSWR4KSA6IHRyaW1tZWQuc2xpY2Uob3BlbklkeCArIDEpO1xuXG4gICAgLy8gZXh0cmEgZm9yIGN1cnJlbmN5XG4gICAgaWYgKGZvcm1hdE5hbWUgPT09ICdjdXJyZW5jeScgJiYgIW9wdFN0ci5pbmNsdWRlcygnOicpKSB7XG4gICAgICBpZiAoIWZvcm1hdE9wdGlvbnMuY3VycmVuY3kpIGZvcm1hdE9wdGlvbnMuY3VycmVuY3kgPSBvcHRTdHIudHJpbSgpO1xuICAgIH0gZWxzZSBpZiAoZm9ybWF0TmFtZSA9PT0gJ3JlbGF0aXZldGltZScgJiYgIW9wdFN0ci5pbmNsdWRlcygnOicpKSB7XG4gICAgICBpZiAoIWZvcm1hdE9wdGlvbnMucmFuZ2UpIGZvcm1hdE9wdGlvbnMucmFuZ2UgPSBvcHRTdHIudHJpbSgpO1xuICAgIH0gZWxzZSB7XG4gICAgICBjb25zdCBvcHRzID0gb3B0U3RyLnNwbGl0KCc7Jyk7XG5cbiAgICAgIG9wdHMuZm9yRWFjaCgob3B0KSA9PiB7XG4gICAgICAgIGlmIChvcHQpIHtcbiAgICAgICAgICBjb25zdCBba2V5LCAuLi5yZXN0XSA9IG9wdC5zcGxpdCgnOicpO1xuICAgICAgICAgIGNvbnN0IHZhbCA9IHJlc3RcbiAgICAgICAgICAgIC5qb2luKCc6JylcbiAgICAgICAgICAgIC50cmltKClcbiAgICAgICAgICAgIC5yZXBsYWNlKC9eJyt8JyskL2csICcnKTsgLy8gdHJpbSBhbmQgcmVwbGFjZSAnJ1xuXG4gICAgICAgICAgY29uc3QgdHJpbW1lZEtleSA9IGtleS50cmltKCk7XG5cbiAgICAgICAgICBpZiAoIWZvcm1hdE9wdGlvbnNbdHJpbW1lZEtleV0pIGZvcm1hdE9wdGlvbnNbdHJpbW1lZEtleV0gPSB2YWw7XG4gICAgICAgICAgaWYgKHZhbCA9PT0gJ2ZhbHNlJykgZm9ybWF0T3B0aW9uc1t0cmltbWVkS2V5XSA9IGZhbHNlO1xuICAgICAgICAgIGlmICh2YWwgPT09ICd0cnVlJykgZm9ybWF0T3B0aW9uc1t0cmltbWVkS2V5XSA9IHRydWU7XG4gICAgICAgICAgaWYgKCFpc05hTih2YWwpICYmIHZhbC50cmltKCkgIT09ICcnKSBmb3JtYXRPcHRpb25zW3RyaW1tZWRLZXldID0gcGFyc2VGbG9hdCh2YWwpO1xuICAgICAgICB9XG4gICAgICB9KTtcbiAgICB9XG4gIH1cblxuICByZXR1cm4ge1xuICAgIGZvcm1hdE5hbWUsXG4gICAgZm9ybWF0T3B0aW9ucyxcbiAgfTtcbn07XG5cbi8vIFRoZSBjYWNoZSBrZXkgaG9sZHMgdGhlIG9wdGlvbnMgb2YgdGhlIHQoKSBjYWxsLCBhbmQgc28gaXRzIG90aGVyIGludGVycG9sYXRlZCB2YWx1ZXM6IGFcbi8vIGZvcm1hdHRlciBpcyBrZXB0IGZvciBlYWNoIG5ldyBvbmUuIFdpdGhvdXQgYSBsaW1pdCwgYSBsb25nIHJ1bm5pbmcgcHJvY2VzcyB0aGF0IGZvcm1hdHMgZXZlclxuLy8gbmV3IGFtb3VudHMsIGRhdGVzIG9yIG5hbWVzIGtlZXBzIHRoZW0gYWxsICgjMjIyNykuXG5jb25zdCBjYWNoZWRGb3JtYXR0ZXJzTGltaXQgPSAxMDAwO1xuXG5jb25zdCBjcmVhdGVDYWNoZWRGb3JtYXR0ZXIgPSAoZm4pID0+IHtcbiAgY29uc3QgY2FjaGUgPSBuZXcgTWFwKCk7XG4gIHJldHVybiAodiwgbCwgbykgPT4ge1xuICAgIGxldCBvcHRGb3JDYWNoZSA9IG87XG4gICAgLy8gdGhlIHZhbHVlIHRvIGZvcm1hdCBpcyBwYXNzZWQgdG8gdGhlIGZvcm1hdHRlciwgbm90IGJ1aWx0IGludG8gaXQ6IG9uZSBmb3JtYXR0ZXIgc2VydmVzXG4gICAgLy8gZXZlcnkgdmFsdWUgKCMyNDkyKS4gT3RoZXIgdmFsdWVzIG9mIHRoZSBjYWxsIHN0YXkgaW4gdGhlIGtleS5cbiAgICBpZiAobz8uaW50ZXJwb2xhdGlvbmtleSAmJiBvW28uaW50ZXJwb2xhdGlvbmtleV0gIT09IHVuZGVmaW5lZCkge1xuICAgICAgb3B0Rm9yQ2FjaGUgPSB7IC4uLm8sIFtvLmludGVycG9sYXRpb25rZXldOiB1bmRlZmluZWQgfTtcbiAgICB9XG4gICAgbGV0IGtleTtcbiAgICB0cnkge1xuICAgICAga2V5ID0gbCArIEpTT04uc3RyaW5naWZ5KG9wdEZvckNhY2hlKTtcbiAgICB9IGNhdGNoIChlKSB7XG4gICAgICAvLyBvcHRpb25zIGFyZSBub3Qgc2VyaWFsaXphYmxlIChlLmcuIEJpZ0ludCBvciBjaXJjdWxhciB2YWx1ZXMpOiBmb3JtYXQgd2l0aG91dCB0aGUgY2FjaGVcbiAgICAgIHJldHVybiBmbihnZXRDbGVhbmVkQ29kZShsKSwgbykodik7XG4gICAgfVxuICAgIGxldCBmcm0gPSBjYWNoZS5nZXQoa2V5KTtcbiAgICBpZiAoIWZybSkge1xuICAgICAgZnJtID0gZm4oZ2V0Q2xlYW5lZENvZGUobCksIG8pO1xuICAgICAgLy8gZm9yZ2V0IHRoZSBvbGRlc3QgZm9ybWF0dGVyLCB3aGljaCBpcyBtYWRlIGFnYWluIGlmIGl0IGlzIG5lZWRlZFxuICAgICAgaWYgKGNhY2hlLnNpemUgPj0gY2FjaGVkRm9ybWF0dGVyc0xpbWl0KSBjYWNoZS5kZWxldGUoY2FjaGUua2V5cygpLm5leHQoKS52YWx1ZSk7XG4gICAgICBjYWNoZS5zZXQoa2V5LCBmcm0pO1xuICAgIH1cbiAgICByZXR1cm4gZnJtKHYpO1xuICB9O1xufTtcblxuY29uc3QgY3JlYXRlTm9uQ2FjaGVkRm9ybWF0dGVyID0gKGZuKSA9PiAodiwgbCwgbykgPT4gZm4oZ2V0Q2xlYW5lZENvZGUobCksIG8pKHYpO1xuXG5jbGFzcyBGb3JtYXR0ZXIge1xuICBjb25zdHJ1Y3RvcihvcHRpb25zID0ge30pIHtcbiAgICB0aGlzLmxvZ2dlciA9IGJhc2VMb2dnZXIuY3JlYXRlKCdmb3JtYXR0ZXInKTtcbiAgICB0aGlzLm9wdGlvbnMgPSBvcHRpb25zO1xuICAgIHRoaXMuaW5pdChvcHRpb25zKTtcbiAgfVxuXG4gIGluaXQoc2VydmljZXMsIG9wdGlvbnMgPSB7IGludGVycG9sYXRpb246IHt9IH0pIHtcbiAgICAvLyB0aGUgaW5zdGFuY2UncyBsb2dnZXIgKHRoZSBjb25zdHJ1Y3RvciBydW5zIGluaXQoKSB3aXRoIHRoZSBvcHRpb25zIGluc3RlYWQgb2YgdGhlIHNlcnZpY2VzKVxuICAgIGlmIChzZXJ2aWNlcz8ubG9nZ2VyPy5jcmVhdGUpIHRoaXMubG9nZ2VyID0gc2VydmljZXMubG9nZ2VyLmNyZWF0ZSgnZm9ybWF0dGVyJyk7XG4gICAgdGhpcy5mb3JtYXRTZXBhcmF0b3IgPSBvcHRpb25zLmludGVycG9sYXRpb24uZm9ybWF0U2VwYXJhdG9yIHx8ICcsJztcbiAgICBjb25zdCBjZiA9IG9wdGlvbnMuY2FjaGVJbkJ1aWx0Rm9ybWF0cyA/IGNyZWF0ZUNhY2hlZEZvcm1hdHRlciA6IGNyZWF0ZU5vbkNhY2hlZEZvcm1hdHRlcjtcbiAgICB0aGlzLmZvcm1hdHMgPSB7XG4gICAgICBudW1iZXI6IGNmKChsbmcsIG9wdCkgPT4ge1xuICAgICAgICBjb25zdCBmb3JtYXR0ZXIgPSBuZXcgSW50bC5OdW1iZXJGb3JtYXQobG5nLCB7IC4uLm9wdCB9KTtcbiAgICAgICAgcmV0dXJuICh2YWwpID0+IGZvcm1hdHRlci5mb3JtYXQodmFsKTtcbiAgICAgIH0pLFxuICAgICAgY3VycmVuY3k6IGNmKChsbmcsIG9wdCkgPT4ge1xuICAgICAgICBjb25zdCBmb3JtYXR0ZXIgPSBuZXcgSW50bC5OdW1iZXJGb3JtYXQobG5nLCB7IC4uLm9wdCwgc3R5bGU6ICdjdXJyZW5jeScgfSk7XG4gICAgICAgIHJldHVybiAodmFsKSA9PiBmb3JtYXR0ZXIuZm9ybWF0KHZhbCk7XG4gICAgICB9KSxcbiAgICAgIGRhdGV0aW1lOiBjZigobG5nLCBvcHQpID0+IHtcbiAgICAgICAgY29uc3QgZm9ybWF0dGVyID0gbmV3IEludGwuRGF0ZVRpbWVGb3JtYXQobG5nLCB7IC4uLm9wdCB9KTtcbiAgICAgICAgcmV0dXJuICh2YWwpID0+IGZvcm1hdHRlci5mb3JtYXQodmFsKTtcbiAgICAgIH0pLFxuICAgICAgcmVsYXRpdmV0aW1lOiBjZigobG5nLCBvcHQpID0+IHtcbiAgICAgICAgY29uc3QgZm9ybWF0dGVyID0gbmV3IEludGwuUmVsYXRpdmVUaW1lRm9ybWF0KGxuZywgeyAuLi5vcHQgfSk7XG4gICAgICAgIHJldHVybiAodmFsKSA9PiBmb3JtYXR0ZXIuZm9ybWF0KHZhbCwgb3B0LnJhbmdlIHx8ICdkYXknKTtcbiAgICAgIH0pLFxuICAgICAgbGlzdDogY2YoKGxuZywgb3B0KSA9PiB7XG4gICAgICAgIGNvbnN0IGZvcm1hdHRlciA9IG5ldyBJbnRsLkxpc3RGb3JtYXQobG5nLCB7IC4uLm9wdCB9KTtcbiAgICAgICAgcmV0dXJuICh2YWwpID0+IGZvcm1hdHRlci5mb3JtYXQodmFsKTtcbiAgICAgIH0pLFxuICAgIH07XG4gIH1cblxuICBhZGQobmFtZSwgZmMpIHtcbiAgICB0aGlzLmZvcm1hdHNbbmFtZS50b0xvd2VyQ2FzZSgpLnRyaW0oKV0gPSBmYztcbiAgfVxuXG4gIGFkZENhY2hlZChuYW1lLCBmYykge1xuICAgIHRoaXMuZm9ybWF0c1tuYW1lLnRvTG93ZXJDYXNlKCkudHJpbSgpXSA9IGNyZWF0ZUNhY2hlZEZvcm1hdHRlcihmYyk7XG4gIH1cblxuICBmb3JtYXQodmFsdWUsIGZvcm1hdCwgbG5nLCBvcHRpb25zID0ge30pIHtcbiAgICBpZiAoIWZvcm1hdCkgcmV0dXJuIHZhbHVlO1xuICAgIGlmICh2YWx1ZSA9PSBudWxsKSByZXR1cm4gdmFsdWU7XG4gICAgY29uc3QgZm9ybWF0cyA9IHNwbGl0Rm9ybWF0cyhmb3JtYXQsIHRoaXMuZm9ybWF0U2VwYXJhdG9yKTtcblxuICAgIGNvbnN0IHJlc3VsdCA9IGZvcm1hdHMucmVkdWNlKChtZW0sIGYpID0+IHtcbiAgICAgIGNvbnN0IHsgZm9ybWF0TmFtZSwgZm9ybWF0T3B0aW9ucyB9ID0gcGFyc2VGb3JtYXRTdHIoZik7XG5cbiAgICAgIGlmICh0aGlzLmZvcm1hdHNbZm9ybWF0TmFtZV0pIHtcbiAgICAgICAgbGV0IGZvcm1hdHRlZCA9IG1lbTtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICAvLyBvcHRpb25zIHBhc3NlZCBleHBsaWNpdCBmb3IgdGhhdCBmb3JtYXR0ZWQgdmFsdWVcbiAgICAgICAgICBjb25zdCB2YWxPcHRpb25zID0gb3B0aW9ucz8uZm9ybWF0UGFyYW1zPy5bb3B0aW9ucy5pbnRlcnBvbGF0aW9ua2V5XSB8fCB7fTtcblxuICAgICAgICAgIC8vIGxhbmd1YWdlXG4gICAgICAgICAgY29uc3QgbCA9IHZhbE9wdGlvbnMubG9jYWxlIHx8IHZhbE9wdGlvbnMubG5nIHx8IG9wdGlvbnMubG9jYWxlIHx8IG9wdGlvbnMubG5nIHx8IGxuZztcblxuICAgICAgICAgIGZvcm1hdHRlZCA9IHRoaXMuZm9ybWF0c1tmb3JtYXROYW1lXShtZW0sIGwsIHtcbiAgICAgICAgICAgIC4uLmZvcm1hdE9wdGlvbnMsXG4gICAgICAgICAgICAuLi5vcHRpb25zLFxuICAgICAgICAgICAgLi4udmFsT3B0aW9ucyxcbiAgICAgICAgICB9KTtcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgICB0aGlzLmxvZ2dlci53YXJuKGVycm9yKTtcbiAgICAgICAgfVxuICAgICAgICByZXR1cm4gZm9ybWF0dGVkO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdGhpcy5sb2dnZXIud2FybihgdGhlcmUgd2FzIG5vIGZvcm1hdCBmdW5jdGlvbiBmb3IgJHtmb3JtYXROYW1lfWApO1xuICAgICAgfVxuICAgICAgcmV0dXJuIG1lbTtcbiAgICB9LCB2YWx1ZSk7XG5cbiAgICByZXR1cm4gcmVzdWx0O1xuICB9XG59XG5cbmV4cG9ydCBkZWZhdWx0IEZvcm1hdHRlcjtcbiIsImltcG9ydCB7IHB1c2hQYXRoLCBpc1N0cmluZywgY2FsbGJhY2tBcGlPZiB9IGZyb20gJy4vdXRpbHMuanMnO1xuaW1wb3J0IGJhc2VMb2dnZXIgZnJvbSAnLi9sb2dnZXIuanMnO1xuaW1wb3J0IEV2ZW50RW1pdHRlciBmcm9tICcuL0V2ZW50RW1pdHRlci5qcyc7XG5cbi8vIEEgZmFpbGVkIGxvYWQgc3RheXMgaW4gdGhlIHN0YXRlLCBzbyBpdCBpcyBub3QgcmVhZCBhZ2FpbiB1bnRpbCBhIHJlbG9hZC4gTGFuZ3VhZ2VzIGFuZCBuYW1lc3BhY2VzIGNhblxuLy8gY29tZSBmcm9tIHJlcXVlc3RzIChhIHNlcnZlcidzIGxhbmd1YWdlIGRldGVjdGlvbiwgaTE4bmV4dC1odHRwLW1pZGRsZXdhcmUncyBnZXRSZXNvdXJjZXNIYW5kbGVyKSwgc29cbi8vIG9ubHkgdGhlIG1vc3QgcmVjZW50IGZhaWx1cmVzIHN0YXk6IG9uZSBlbnRyeSBwZXIgbWFkZS11cCB2YWx1ZSB3b3VsZCBncm93IHdpdGhvdXQgZW5kLlxuY29uc3QgbWF4RmFpbGVkTG9hZHMgPSAxMDAwO1xuXG5jb25zdCByZW1vdmVQZW5kaW5nID0gKHEsIG5hbWUpID0+IHtcbiAgaWYgKHEucGVuZGluZ1tuYW1lXSAhPT0gdW5kZWZpbmVkKSB7XG4gICAgZGVsZXRlIHEucGVuZGluZ1tuYW1lXTtcbiAgICBxLnBlbmRpbmdDb3VudC0tO1xuICB9XG59O1xuXG5jbGFzcyBDb25uZWN0b3IgZXh0ZW5kcyBFdmVudEVtaXR0ZXIge1xuICBjb25zdHJ1Y3RvcihiYWNrZW5kLCBzdG9yZSwgc2VydmljZXMsIG9wdGlvbnMgPSB7fSkge1xuICAgIHN1cGVyKCk7XG5cbiAgICB0aGlzLmJhY2tlbmQgPSBiYWNrZW5kO1xuICAgIHRoaXMuc3RvcmUgPSBzdG9yZTtcbiAgICB0aGlzLnNlcnZpY2VzID0gc2VydmljZXM7XG4gICAgdGhpcy5sYW5ndWFnZVV0aWxzID0gc2VydmljZXMubGFuZ3VhZ2VVdGlscztcbiAgICB0aGlzLm9wdGlvbnMgPSBvcHRpb25zO1xuICAgIHRoaXMubG9nZ2VyID0gKHNlcnZpY2VzLmxvZ2dlciB8fCBiYXNlTG9nZ2VyKS5jcmVhdGUoJ2JhY2tlbmRDb25uZWN0b3InKTtcblxuICAgIHRoaXMud2FpdGluZ1JlYWRzID0gW107XG4gICAgdGhpcy5tYXhQYXJhbGxlbFJlYWRzID0gb3B0aW9ucy5tYXhQYXJhbGxlbFJlYWRzIHx8IDEwO1xuICAgIHRoaXMucmVhZGluZ0NhbGxzID0gMDtcblxuICAgIHRoaXMubWF4UmV0cmllcyA9IG9wdGlvbnMubWF4UmV0cmllcyA+PSAwID8gb3B0aW9ucy5tYXhSZXRyaWVzIDogNTtcbiAgICB0aGlzLnJldHJ5VGltZW91dCA9IG9wdGlvbnMucmV0cnlUaW1lb3V0ID49IDEgPyBvcHRpb25zLnJldHJ5VGltZW91dCA6IDM1MDtcblxuICAgIHRoaXMuc3RhdGUgPSB7fTtcbiAgICB0aGlzLmZhaWxlZCA9IG5ldyBTZXQoKTtcbiAgICB0aGlzLnF1ZXVlID0gW107XG5cbiAgICB0aGlzLmJhY2tlbmQ/LmluaXQ/LihzZXJ2aWNlcywgb3B0aW9ucy5iYWNrZW5kLCBvcHRpb25zKTtcbiAgICB0aGlzLmNhbGxiYWNrQXBpID0gY2FsbGJhY2tBcGlPZih0aGlzLmJhY2tlbmQpO1xuICAgIGlmIChcbiAgICAgIHRoaXMuYmFja2VuZCAmJlxuICAgICAgdGhpcy5jYWxsYmFja0FwaSA9PT0gdW5kZWZpbmVkICYmXG4gICAgICAodGhpcy5iYWNrZW5kLnJlYWQgfHwgdGhpcy5iYWNrZW5kLmNyZWF0ZSlcbiAgICApIHtcbiAgICAgIHRoaXMubG9nZ2VyLmRlcHJlY2F0ZShcbiAgICAgICAgJ2JhY2tlbmQ6IHNldCBjYWxsYmFja0FwaSB0byBkZWNsYXJlIHRoZSBjYWxsaW5nIGNvbnZlbnRpb24gKHRydWU6IHJlYWQobGFuZ3VhZ2UsIG5hbWVzcGFjZSwgY2FsbGJhY2spIGFuZCBjcmVhdGUobGFuZ3VhZ2VzLCBuYW1lc3BhY2UsIGtleSwgZmFsbGJhY2tWYWx1ZSwgY2FsbGJhY2ssIG9wdGlvbnMpOyBmYWxzZTogYm90aCByZXR1cm4gYSBwcm9taXNlIG9yIGEgdmFsdWUpOyBndWVzc2luZyBpdCBmcm9tIHRoZSBudW1iZXIgb2YgcGFyYW1ldGVycyBpcyBkZXByZWNhdGVkJyxcbiAgICAgICk7XG4gICAgfVxuICB9XG5cbiAgcXVldWVMb2FkKGxhbmd1YWdlcywgbmFtZXNwYWNlcywgb3B0aW9ucywgY2FsbGJhY2spIHtcbiAgICAvLyBmaW5kIHdoYXQgbmVlZHMgdG8gYmUgbG9hZGVkXG4gICAgY29uc3QgdG9Mb2FkID0ge307XG4gICAgY29uc3QgcGVuZGluZyA9IHt9O1xuICAgIGNvbnN0IHRvTG9hZExhbmd1YWdlcyA9IHt9O1xuICAgIGNvbnN0IHRvTG9hZE5hbWVzcGFjZXMgPSB7fTtcblxuICAgIGxhbmd1YWdlcy5mb3JFYWNoKChsbmcpID0+IHtcbiAgICAgIGxldCBoYXNBbGxOYW1lc3BhY2VzID0gdHJ1ZTtcblxuICAgICAgbmFtZXNwYWNlcy5mb3JFYWNoKChucykgPT4ge1xuICAgICAgICBjb25zdCBuYW1lID0gYCR7bG5nfXwke25zfWA7XG5cbiAgICAgICAgaWYgKCFvcHRpb25zLnJlbG9hZCAmJiB0aGlzLnN0b3JlLmhhc1Jlc291cmNlQnVuZGxlKGxuZywgbnMpKSB7XG4gICAgICAgICAgdGhpcy5zdGF0ZVtuYW1lXSA9IDI7IC8vIGxvYWRlZFxuICAgICAgICB9IGVsc2UgaWYgKCFvcHRpb25zLnJlbG9hZCAmJiB0aGlzLnN0YXRlW25hbWVdIDwgMCkge1xuICAgICAgICAgIC8vIG5vdGhpbmcgdG8gZG8gZm9yIGVycjsgYSByZWxvYWQgdHJpZXMgYWdhaW5cbiAgICAgICAgfSBlbHNlIGlmICh0aGlzLnN0YXRlW25hbWVdID09PSAxKSB7XG4gICAgICAgICAgaWYgKHBlbmRpbmdbbmFtZV0gPT09IHVuZGVmaW5lZCkgcGVuZGluZ1tuYW1lXSA9IHRydWU7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgdGhpcy5zdGF0ZVtuYW1lXSA9IDE7IC8vIHBlbmRpbmdcblxuICAgICAgICAgIGhhc0FsbE5hbWVzcGFjZXMgPSBmYWxzZTtcblxuICAgICAgICAgIGlmIChwZW5kaW5nW25hbWVdID09PSB1bmRlZmluZWQpIHBlbmRpbmdbbmFtZV0gPSB0cnVlO1xuICAgICAgICAgIGlmICh0b0xvYWRbbmFtZV0gPT09IHVuZGVmaW5lZCkgdG9Mb2FkW25hbWVdID0gdHJ1ZTtcbiAgICAgICAgICBpZiAodG9Mb2FkTmFtZXNwYWNlc1tuc10gPT09IHVuZGVmaW5lZCkgdG9Mb2FkTmFtZXNwYWNlc1tuc10gPSB0cnVlO1xuICAgICAgICB9XG4gICAgICB9KTtcblxuICAgICAgaWYgKCFoYXNBbGxOYW1lc3BhY2VzKSB0b0xvYWRMYW5ndWFnZXNbbG5nXSA9IHRydWU7XG4gICAgfSk7XG5cbiAgICBpZiAoT2JqZWN0LmtleXModG9Mb2FkKS5sZW5ndGggfHwgT2JqZWN0LmtleXMocGVuZGluZykubGVuZ3RoKSB7XG4gICAgICB0aGlzLnF1ZXVlLnB1c2goe1xuICAgICAgICBwZW5kaW5nLFxuICAgICAgICBwZW5kaW5nQ291bnQ6IE9iamVjdC5rZXlzKHBlbmRpbmcpLmxlbmd0aCxcbiAgICAgICAgbG9hZGVkOiB7fSxcbiAgICAgICAgZXJyb3JzOiBbXSxcbiAgICAgICAgY2FsbGJhY2ssXG4gICAgICB9KTtcbiAgICB9XG5cbiAgICByZXR1cm4ge1xuICAgICAgdG9Mb2FkOiBPYmplY3Qua2V5cyh0b0xvYWQpLFxuICAgICAgcGVuZGluZzogT2JqZWN0LmtleXMocGVuZGluZyksXG4gICAgICB0b0xvYWRMYW5ndWFnZXM6IE9iamVjdC5rZXlzKHRvTG9hZExhbmd1YWdlcyksXG4gICAgICB0b0xvYWROYW1lc3BhY2VzOiBPYmplY3Qua2V5cyh0b0xvYWROYW1lc3BhY2VzKSxcbiAgICB9O1xuICB9XG5cbiAgbG9hZGVkKG5hbWUsIGVyciwgZGF0YSkge1xuICAgIGNvbnN0IHMgPSBuYW1lLnNwbGl0KCd8Jyk7XG4gICAgY29uc3QgbG5nID0gc1swXTtcbiAgICBjb25zdCBucyA9IHNbMV07XG5cbiAgICBpZiAoZXJyKSB0aGlzLmVtaXQoJ2ZhaWxlZExvYWRpbmcnLCBsbmcsIG5zLCBlcnIpO1xuXG4gICAgaWYgKCFlcnIgJiYgZGF0YSkge1xuICAgICAgdGhpcy5zdG9yZS5hZGRSZXNvdXJjZUJ1bmRsZShsbmcsIG5zLCBkYXRhLCB1bmRlZmluZWQsIHVuZGVmaW5lZCwgeyBza2lwQ29weTogdHJ1ZSB9KTtcbiAgICB9XG5cbiAgICAvLyBzZXQgbG9hZGVkXG4gICAgdGhpcy5zdGF0ZVtuYW1lXSA9IGVyciA/IC0xIDogMjtcbiAgICBpZiAoZXJyICYmIGRhdGEpIHRoaXMuc3RhdGVbbmFtZV0gPSAwO1xuICAgIHRoaXMuZmFpbGVkLmRlbGV0ZShuYW1lKTtcbiAgICBpZiAoZXJyKSB7XG4gICAgICB0aGlzLmZhaWxlZC5hZGQobmFtZSk7XG4gICAgICBpZiAodGhpcy5mYWlsZWQuc2l6ZSA+IG1heEZhaWxlZExvYWRzKSB7XG4gICAgICAgIGNvbnN0IG9sZGVzdCA9IHRoaXMuZmFpbGVkLnZhbHVlcygpLm5leHQoKS52YWx1ZTtcbiAgICAgICAgdGhpcy5mYWlsZWQuZGVsZXRlKG9sZGVzdCk7XG4gICAgICAgIC8vIGZvcmdldCBpdCB1bmxlc3MgaXQgaXMgYmVpbmcgcmVhZCBhZ2FpbjogYSBsYXRlciBsb2FkIHJlYWRzIGl0IGFnYWluXG4gICAgICAgIGlmICh0aGlzLnN0YXRlW29sZGVzdF0gPCAxKSBkZWxldGUgdGhpcy5zdGF0ZVtvbGRlc3RdO1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIGNvbnNvbGlkYXRlZCBsb2FkaW5nIGRvbmUgaW4gdGhpcyBydW4gLSBvbmx5IGVtaXQgb25jZSBmb3IgYSBsb2FkZWQgbmFtZXNwYWNlXG4gICAgY29uc3QgbG9hZGVkID0ge307XG4gICAgLy8gYW4gZXJyb3IgdGhyb3duIGJ5IGEgY2FsbGJhY2s6IHRoZSBvdGhlciBjYWxsYmFja3MgYW5kIHRoZSBsb2FkZWQgZXZlbnQgc3RpbGwgcnVuLCB0aGVuIGl0IGlzIHRocm93biBvblxuICAgIGNvbnN0IHRocm93biA9IFtdO1xuXG4gICAgLy8gY2FsbGJhY2sgaWYgcmVhZHlcbiAgICB0aGlzLnF1ZXVlLmZvckVhY2goKHEpID0+IHtcbiAgICAgIHB1c2hQYXRoKHEubG9hZGVkLCBbbG5nXSwgbnMpO1xuICAgICAgcmVtb3ZlUGVuZGluZyhxLCBuYW1lKTtcblxuICAgICAgaWYgKGVycikgcS5lcnJvcnMucHVzaChlcnIpO1xuXG4gICAgICBpZiAocS5wZW5kaW5nQ291bnQgPT09IDAgJiYgIXEuZG9uZSkge1xuICAgICAgICAvLyBvbmx5IGRvIG9uY2UgcGVyIGxvYWRlZCAtPiB0aGlzLmVtaXQoJ2xvYWRlZCcsIHEubG9hZGVkKTtcbiAgICAgICAgT2JqZWN0LmtleXMocS5sb2FkZWQpLmZvckVhY2goKGwpID0+IHtcbiAgICAgICAgICBpZiAoIU9iamVjdC5wcm90b3R5cGUuaGFzT3duUHJvcGVydHkuY2FsbChsb2FkZWQsIGwpKSBsb2FkZWRbbF0gPSB7fTtcbiAgICAgICAgICBjb25zdCBsb2FkZWRLZXlzID0gcS5sb2FkZWRbbF07XG4gICAgICAgICAgaWYgKGxvYWRlZEtleXMubGVuZ3RoKSB7XG4gICAgICAgICAgICBsb2FkZWRLZXlzLmZvckVhY2goKG4pID0+IHtcbiAgICAgICAgICAgICAgaWYgKGxvYWRlZFtsXVtuXSA9PT0gdW5kZWZpbmVkKSBsb2FkZWRbbF1bbl0gPSB0cnVlO1xuICAgICAgICAgICAgfSk7XG4gICAgICAgICAgfVxuICAgICAgICB9KTtcblxuICAgICAgICBxLmRvbmUgPSB0cnVlO1xuICAgICAgICB0cnkge1xuICAgICAgICAgIGlmIChxLmVycm9ycy5sZW5ndGgpIHtcbiAgICAgICAgICAgIHEuY2FsbGJhY2socS5lcnJvcnMpO1xuICAgICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICBxLmNhbGxiYWNrKCk7XG4gICAgICAgICAgfVxuICAgICAgICB9IGNhdGNoIChlKSB7XG4gICAgICAgICAgdGhyb3duLnB1c2goZSk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9KTtcblxuICAgIC8vIHJlbW92ZSBkb25lIGxvYWQgcmVxdWVzdHNcbiAgICB0aGlzLnF1ZXVlID0gdGhpcy5xdWV1ZS5maWx0ZXIoKHEpID0+ICFxLmRvbmUpO1xuXG4gICAgLy8gZW1pdCBjb25zb2xpZGF0ZWQgbG9hZGVkIGV2ZW50XG4gICAgdGhpcy5lbWl0KCdsb2FkZWQnLCBsb2FkZWQpO1xuXG4gICAgaWYgKHRocm93bi5sZW5ndGgpIHRocm93IHRocm93blswXTtcbiAgfVxuXG4gIHJlYWQobG5nLCBucywgZmNOYW1lLCB0cmllZCA9IDAsIHdhaXQgPSB0aGlzLnJldHJ5VGltZW91dCwgY2FsbGJhY2spIHtcbiAgICBpZiAoIWxuZy5sZW5ndGgpIHJldHVybiBjYWxsYmFjayhudWxsLCB7fSk7IC8vIG5vdGluZyB0byBsb2FkXG5cbiAgICAvLyBMaW1pdCBwYXJhbGxlbGlzbSBvZiBjYWxscyB0byBiYWNrZW5kXG4gICAgLy8gVGhpcyBpcyBuZWVkZWQgdG8gcHJldmVudCB0cnlpbmcgdG8gb3BlbiB0aG91c2FuZHMgb2ZcbiAgICAvLyBzb2NrZXRzIG9yIGZpbGUgZGVzY3JpcHRvcnMsIHdoaWNoIGNhbiBjYXVzZSBmYWlsdXJlc1xuICAgIC8vIGFuZCBhY3R1YWxseSBtYWtlIHRoZSBlbnRpcmUgcHJvY2VzcyB0YWtlIGxvbmdlci5cbiAgICBpZiAodGhpcy5yZWFkaW5nQ2FsbHMgPj0gdGhpcy5tYXhQYXJhbGxlbFJlYWRzKSB7XG4gICAgICB0aGlzLndhaXRpbmdSZWFkcy5wdXNoKHsgbG5nLCBucywgZmNOYW1lLCB0cmllZCwgd2FpdCwgY2FsbGJhY2sgfSk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIHRoaXMucmVhZGluZ0NhbGxzKys7XG5cbiAgICBjb25zdCByZXNvbHZlciA9IChlcnIsIGRhdGEpID0+IHtcbiAgICAgIHRoaXMucmVhZGluZ0NhbGxzLS07XG4gICAgICBpZiAodGhpcy53YWl0aW5nUmVhZHMubGVuZ3RoID4gMCkge1xuICAgICAgICBjb25zdCBuZXh0ID0gdGhpcy53YWl0aW5nUmVhZHMuc2hpZnQoKTtcbiAgICAgICAgdGhpcy5yZWFkKG5leHQubG5nLCBuZXh0Lm5zLCBuZXh0LmZjTmFtZSwgbmV4dC50cmllZCwgbmV4dC53YWl0LCBuZXh0LmNhbGxiYWNrKTtcbiAgICAgIH1cbiAgICAgIGlmIChlcnIgJiYgZGF0YSAvKiA9IHJldHJ5RmxhZyAqLyAmJiB0cmllZCA8IHRoaXMubWF4UmV0cmllcykge1xuICAgICAgICBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICAgICAgICB0aGlzLnJlYWQobG5nLCBucywgZmNOYW1lLCB0cmllZCArIDEsIHdhaXQgKiAyLCBjYWxsYmFjayk7XG4gICAgICAgIH0sIHdhaXQpO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBjYWxsYmFjayhlcnIsIGRhdGEpO1xuICAgIH07XG5cbiAgICBjb25zdCBmYyA9IHRoaXMuYmFja2VuZFtmY05hbWVdLmJpbmQodGhpcy5iYWNrZW5kKTtcbiAgICBpZiAodGhpcy5jYWxsYmFja0FwaSA9PT0gZmFsc2UgfHwgKHRoaXMuY2FsbGJhY2tBcGkgPT09IHVuZGVmaW5lZCAmJiBmYy5sZW5ndGggPT09IDIpKSB7XG4gICAgICAvLyBubyBjYWxsYmFja1xuICAgICAgbGV0IHI7XG4gICAgICB0cnkge1xuICAgICAgICByID0gZmMobG5nLCBucyk7XG4gICAgICB9IGNhdGNoIChlcnIpIHtcbiAgICAgICAgcmVzb2x2ZXIoZXJyKTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgLy8gb3V0c2lkZSB0aGUgdHJ5IGFuZCBub3Qgd2l0aCAuY2F0Y2goKTogYW4gZXJyb3IgdGhyb3duIGJ5IHRoZSBjYWxsYmFjayBtdXN0IG5vdCBjYWxsIHRoZSByZXNvbHZlciBhZ2FpblxuICAgICAgaWYgKHIgJiYgdHlwZW9mIHIudGhlbiA9PT0gJ2Z1bmN0aW9uJykge1xuICAgICAgICAvLyBwcm9taXNlXG4gICAgICAgIHIudGhlbigoZGF0YSkgPT4gcmVzb2x2ZXIobnVsbCwgZGF0YSksIHJlc29sdmVyKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIC8vIHN5bmNcbiAgICAgICAgcmVzb2x2ZXIobnVsbCwgcik7XG4gICAgICB9XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgLy8gbm9ybWFsIHdpdGggY2FsbGJhY2tcbiAgICByZXR1cm4gZmMobG5nLCBucywgcmVzb2x2ZXIpO1xuICB9XG5cbiAgcHJlcGFyZUxvYWRpbmcobGFuZ3VhZ2VzLCBuYW1lc3BhY2VzLCBvcHRpb25zID0ge30sIGNhbGxiYWNrKSB7XG4gICAgaWYgKCF0aGlzLmJhY2tlbmQpIHtcbiAgICAgIHRoaXMubG9nZ2VyLndhcm4oJ05vIGJhY2tlbmQgd2FzIGFkZGVkIHZpYSBpMThuZXh0LnVzZS4gV2lsbCBub3QgbG9hZCByZXNvdXJjZXMuJyk7XG4gICAgICByZXR1cm4gY2FsbGJhY2sgJiYgY2FsbGJhY2soKTtcbiAgICB9XG5cbiAgICBpZiAoaXNTdHJpbmcobGFuZ3VhZ2VzKSkgbGFuZ3VhZ2VzID0gdGhpcy5sYW5ndWFnZVV0aWxzLnRvUmVzb2x2ZUhpZXJhcmNoeShsYW5ndWFnZXMpO1xuICAgIGlmIChpc1N0cmluZyhuYW1lc3BhY2VzKSkgbmFtZXNwYWNlcyA9IFtuYW1lc3BhY2VzXTtcblxuICAgIGNvbnN0IHRvTG9hZCA9IHRoaXMucXVldWVMb2FkKGxhbmd1YWdlcywgbmFtZXNwYWNlcywgb3B0aW9ucywgY2FsbGJhY2spO1xuICAgIGlmICghdG9Mb2FkLnRvTG9hZC5sZW5ndGgpIHtcbiAgICAgIGlmICghdG9Mb2FkLnBlbmRpbmcubGVuZ3RoKSBjYWxsYmFjaygpOyAvLyBub3RoaW5nIHRvIGxvYWQgYW5kIG5vIHBlbmRpbmdzLi4uY2FsbGJhY2sgbm93XG4gICAgICByZXR1cm4gbnVsbDsgLy8gcGVuZGluZ3Mgd2lsbCB0cmlnZ2VyIGNhbGxiYWNrXG4gICAgfVxuXG4gICAgLy8gQSBzeW5jaHJvbm91cyBiYWNrZW5kIGNhbGxzIGJhY2sgaW5zaWRlIGxvYWRPbmUsIHNvIGFuIGVycm9yIHRocm93biBieSBhIGNhbGxiYWNrIG9yIGEgbG9hZGVkXG4gICAgLy8gbGlzdGVuZXIgbGFuZHMgaGVyZTogdGhlIG90aGVyIG5hbWVzcGFjZXMgYXJlIHN0aWxsIHJlYWQsIHRoZW4gdGhlIGZpcnN0IGVycm9yIGlzIHRocm93biBvblxuICAgIGxldCB0aHJvd247XG4gICAgdG9Mb2FkLnRvTG9hZC5mb3JFYWNoKChuYW1lKSA9PiB7XG4gICAgICB0cnkge1xuICAgICAgICB0aGlzLmxvYWRPbmUobmFtZSk7XG4gICAgICB9IGNhdGNoIChlKSB7XG4gICAgICAgIGlmICghdGhyb3duKSB0aHJvd24gPSB7IGVycm9yOiBlIH07XG4gICAgICB9XG4gICAgfSk7XG4gICAgaWYgKHRocm93bikgdGhyb3cgdGhyb3duLmVycm9yO1xuICB9XG5cbiAgbG9hZChsYW5ndWFnZXMsIG5hbWVzcGFjZXMsIGNhbGxiYWNrKSB7XG4gICAgdGhpcy5wcmVwYXJlTG9hZGluZyhsYW5ndWFnZXMsIG5hbWVzcGFjZXMsIHt9LCBjYWxsYmFjayk7XG4gIH1cblxuICByZWxvYWQobGFuZ3VhZ2VzLCBuYW1lc3BhY2VzLCBjYWxsYmFjaykge1xuICAgIHRoaXMucHJlcGFyZUxvYWRpbmcobGFuZ3VhZ2VzLCBuYW1lc3BhY2VzLCB7IHJlbG9hZDogdHJ1ZSB9LCBjYWxsYmFjayk7XG4gIH1cblxuICBsb2FkT25lKG5hbWUsIHByZWZpeCA9ICcnKSB7XG4gICAgY29uc3QgcyA9IG5hbWUuc3BsaXQoJ3wnKTtcbiAgICBjb25zdCBsbmcgPSBzWzBdO1xuICAgIGNvbnN0IG5zID0gc1sxXTtcblxuICAgIHRoaXMucmVhZChsbmcsIG5zLCAncmVhZCcsIHVuZGVmaW5lZCwgdW5kZWZpbmVkLCAoZXJyLCBkYXRhKSA9PiB7XG4gICAgICBpZiAoZXJyKSB0aGlzLmxvZ2dlci53YXJuKGAke3ByZWZpeH1sb2FkaW5nIG5hbWVzcGFjZSAke25zfSBmb3IgbGFuZ3VhZ2UgJHtsbmd9IGZhaWxlZGAsIGVycik7XG4gICAgICBpZiAoIWVyciAmJiBkYXRhKVxuICAgICAgICB0aGlzLmxvZ2dlci5sb2coYCR7cHJlZml4fWxvYWRlZCBuYW1lc3BhY2UgJHtuc30gZm9yIGxhbmd1YWdlICR7bG5nfWAsIGRhdGEpO1xuXG4gICAgICB0aGlzLmxvYWRlZChuYW1lLCBlcnIsIGRhdGEpO1xuICAgIH0pO1xuICB9XG5cbiAgLy8gaGFzTG9hZGVkTmFtZXNwYWNlOiB0aGUgY2hlY2sgb2YgdGhlIGNhbGxpbmcgaW5zdGFuY2U7IHRoZSBjb25uZWN0b3IgKGFuZCBpdHMgc2VydmljZXMpIGlzIHNoYXJlZCB3aXRoIGFsbCBjbG9uZXMsXG4gIC8vIHNvIGEgZGlyZWN0IGNhbGwgd2l0aG91dCBpdCBjaGVja3MgdGhlIG5ld2VzdCBjbG9uZSwgb3IgdGhlIGluc3RhbmNlIHRoYXQgY3JlYXRlZCB0aGUgY29ubmVjdG9yXG4gIHNhdmVNaXNzaW5nKFxuICAgIGxhbmd1YWdlcyxcbiAgICBuYW1lc3BhY2UsXG4gICAga2V5LFxuICAgIGZhbGxiYWNrVmFsdWUsXG4gICAgaXNVcGRhdGUsXG4gICAgb3B0aW9ucyA9IHt9LFxuICAgIGNsYiA9ICgpID0+IHt9LFxuICAgIGhhc0xvYWRlZE5hbWVzcGFjZSA9IHRoaXMubmV3ZXN0Q2xvbmVIYXNMb2FkZWROYW1lc3BhY2UgfHxcbiAgICAgIHRoaXMuc2VydmljZXM/LnV0aWxzPy5oYXNMb2FkZWROYW1lc3BhY2UsXG4gICkge1xuICAgIGlmIChoYXNMb2FkZWROYW1lc3BhY2UgJiYgIWhhc0xvYWRlZE5hbWVzcGFjZShuYW1lc3BhY2UpKSB7XG4gICAgICB0aGlzLmxvZ2dlci53YXJuKFxuICAgICAgICBgZGlkIG5vdCBzYXZlIGtleSBcIiR7a2V5fVwiIGFzIHRoZSBuYW1lc3BhY2UgXCIke25hbWVzcGFjZX1cIiB3YXMgbm90IHlldCBsb2FkZWRgLFxuICAgICAgICAnVGhpcyBtZWFucyBzb21ldGhpbmcgSVMgV1JPTkcgaW4geW91ciBzZXR1cC4gWW91IGFjY2VzcyB0aGUgdCBmdW5jdGlvbiBiZWZvcmUgaTE4bmV4dC5pbml0IC8gaTE4bmV4dC5sb2FkTmFtZXNwYWNlIC8gaTE4bmV4dC5jaGFuZ2VMYW5ndWFnZSB3YXMgZG9uZS4gV2FpdCBmb3IgdGhlIGNhbGxiYWNrIG9yIFByb21pc2UgdG8gcmVzb2x2ZSBiZWZvcmUgYWNjZXNzaW5nIGl0ISEhJyxcbiAgICAgICk7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgLy8gaWdub3JlIG5vbiB2YWxpZCBrZXlzXG4gICAgaWYgKGtleSA9PT0gdW5kZWZpbmVkIHx8IGtleSA9PT0gbnVsbCB8fCBrZXkgPT09ICcnKSByZXR1cm47XG5cbiAgICBpZiAodGhpcy5iYWNrZW5kPy5jcmVhdGUpIHtcbiAgICAgIGNvbnN0IG9wdHMgPSB7XG4gICAgICAgIC4uLm9wdGlvbnMsXG4gICAgICAgIGlzVXBkYXRlLFxuICAgICAgfTtcbiAgICAgIGNvbnN0IGZjID0gdGhpcy5iYWNrZW5kLmNyZWF0ZS5iaW5kKHRoaXMuYmFja2VuZCk7XG4gICAgICBpZiAodGhpcy5jYWxsYmFja0FwaSA9PT0gZmFsc2UgfHwgKHRoaXMuY2FsbGJhY2tBcGkgPT09IHVuZGVmaW5lZCAmJiBmYy5sZW5ndGggPCA2KSkge1xuICAgICAgICAvLyBubyBjYWxsYmFja1xuICAgICAgICB0cnkge1xuICAgICAgICAgIGxldCByO1xuICAgICAgICAgIGlmICh0aGlzLmNhbGxiYWNrQXBpID09PSBmYWxzZSB8fCBmYy5sZW5ndGggPT09IDUpIHtcbiAgICAgICAgICAgIC8vIGZ1dHVyZSBjYWxsYmFjay1sZXNzIGFwaSBmb3IgaTE4bmV4dC1sb2NpemUtYmFja2VuZFxuICAgICAgICAgICAgciA9IGZjKGxhbmd1YWdlcywgbmFtZXNwYWNlLCBrZXksIGZhbGxiYWNrVmFsdWUsIG9wdHMpO1xuICAgICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICByID0gZmMobGFuZ3VhZ2VzLCBuYW1lc3BhY2UsIGtleSwgZmFsbGJhY2tWYWx1ZSk7XG4gICAgICAgICAgfVxuICAgICAgICAgIGlmIChyICYmIHR5cGVvZiByLnRoZW4gPT09ICdmdW5jdGlvbicpIHtcbiAgICAgICAgICAgIC8vIHByb21pc2VcbiAgICAgICAgICAgIHIudGhlbigoZGF0YSkgPT4gY2xiKG51bGwsIGRhdGEpKS5jYXRjaChjbGIpO1xuICAgICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICAvLyBzeW5jXG4gICAgICAgICAgICBjbGIobnVsbCwgcik7XG4gICAgICAgICAgfVxuICAgICAgICB9IGNhdGNoIChlcnIpIHtcbiAgICAgICAgICBjbGIoZXJyKTtcbiAgICAgICAgfVxuICAgICAgfSBlbHNlIHtcbiAgICAgICAgLy8gbm9ybWFsIHdpdGggY2FsbGJhY2tcbiAgICAgICAgZmMobGFuZ3VhZ2VzLCBuYW1lc3BhY2UsIGtleSwgZmFsbGJhY2tWYWx1ZSwgY2xiIC8qIHVudXNlZCBjYWxsYmFjayAqLywgb3B0cyk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgLy8gd3JpdGUgdG8gc3RvcmUgdG8gYXZvaWQgcmVzZW5kaW5nXG4gICAgaWYgKCFsYW5ndWFnZXMgfHwgIWxhbmd1YWdlc1swXSkgcmV0dXJuO1xuICAgIHRoaXMuc3RvcmUuYWRkUmVzb3VyY2UobGFuZ3VhZ2VzWzBdLCBuYW1lc3BhY2UsIGtleSwgZmFsbGJhY2tWYWx1ZSk7XG4gIH1cbn1cblxuZXhwb3J0IGRlZmF1bHQgQ29ubmVjdG9yO1xuIiwiaW1wb3J0IHsgaXNTdHJpbmcgfSBmcm9tICcuL3V0aWxzLmpzJztcblxuZXhwb3J0IGNvbnN0IGdldCA9ICgpID0+ICh7XG4gIGRlYnVnOiBmYWxzZSxcbiAgaW5pdEFzeW5jOiB0cnVlLFxuXG4gIG5zOiBbJ3RyYW5zbGF0aW9uJ10sXG4gIGRlZmF1bHROUzogWyd0cmFuc2xhdGlvbiddLFxuICBmYWxsYmFja0xuZzogZmFsc2UsIC8vIHN0cmluZywgYXJyYXksIG9iamVjdCBvciBmdW5jdGlvbjsgJ2Rldicgb25seSB3aGVuIHNldFxuICBmYWxsYmFja05TOiBmYWxzZSwgLy8gc3RyaW5nIG9yIGFycmF5IG9mIG5hbWVzcGFjZXNcblxuICBzdXBwb3J0ZWRMbmdzOiBmYWxzZSwgLy8gYXJyYXkgd2l0aCBzdXBwb3J0ZWQgbGFuZ3VhZ2VzXG4gIG5vbkV4cGxpY2l0U3VwcG9ydGVkTG5nczogZmFsc2UsXG4gIGxvYWQ6ICdhbGwnLCAvLyB8IGN1cnJlbnRPbmx5IHwgbGFuZ3VhZ2VPbmx5XG4gIHByZWxvYWQ6IGZhbHNlLCAvLyBhcnJheSB3aXRoIHByZWxvYWQgbGFuZ3VhZ2VzXG5cbiAga2V5U2VwYXJhdG9yOiAnLicsXG4gIG5zU2VwYXJhdG9yOiAnOicsXG4gIHBsdXJhbFNlcGFyYXRvcjogJ18nLFxuICBjb250ZXh0U2VwYXJhdG9yOiAnXycsXG5cbiAgLy8gU2VsZWN0b3IgQVBJIHJ1bnRpbWUgbW9kZS4gTWlycm9ycyB0aGUgVHlwZU9wdGlvbnMgYGVuYWJsZVNlbGVjdG9yYCBmbGFnLlxuICAvLyAtIGZhbHNlIC8gdHJ1ZSAvICdvcHRpbWl6ZSc6IGxlZ2FjeSBydWxlIOKAlCBvbmx5IGEgbGVhZGluZyAqc2Vjb25kYXJ5KiBuYW1lc3BhY2VcbiAgLy8gICBpbiBhIG11bHRpLWVsZW1lbnQgbnMgYXJyYXkgaXMgcmV3cml0dGVuIGFzIGEgbmFtZXNwYWNlIHByZWZpeCAodjI1LjguMTkpXG4gIC8vIC0gJ3N0cmljdCc6IGFsd2F5cyB0cmVhdCBwYXRoWzBdIGFzIGEgbmFtZXNwYWNlIHByZWZpeCB3aGVuIGl0IG1hdGNoZXMgdGhlXG4gIC8vICAgc2NvcGUncyBuYW1lc3BhY2UgbGlzdCwgaW5jbHVkaW5nIHRoZSBwcmltYXJ5IGFuZCBzaW5nbGUtbnMgaG9va3MuXG4gIC8vICAgUGFpcnMgd2l0aCBgTnNSZXNvdXJjZWAgZHJvcHBpbmcgaXRzIGZsYXR0ZW5lZC1wcmltYXJ5IHVuaW9uIGF0IHRoZSB0eXBlXG4gIC8vICAgbGV2ZWwuIE9wdC1pbjsgZGVmYXVsdCBiZWhhdmlvciBpcyB1bmNoYW5nZWQuXG4gIGVuYWJsZVNlbGVjdG9yOiBmYWxzZSxcblxuICBwYXJ0aWFsQnVuZGxlZExhbmd1YWdlczogZmFsc2UsIC8vIGFsbG93IGJ1bmRsaW5nIGNlcnRhaW4gbGFuZ3VhZ2VzIHRoYXQgYXJlIG5vdCByZW1vdGVseSBmZXRjaGVkXG4gIHNhdmVNaXNzaW5nOiBmYWxzZSwgLy8gZW5hYmxlIHRvIHNlbmQgbWlzc2luZyB2YWx1ZXNcbiAgdXBkYXRlTWlzc2luZzogZmFsc2UsIC8vIGVuYWJsZSB0byB1cGRhdGUgZGVmYXVsdCB2YWx1ZXMgaWYgZGlmZmVyZW50IGZyb20gdHJhbnNsYXRlZCB2YWx1ZSAob25seSB1c2VmdWwgb24gaW5pdGlhbCBkZXZlbG9wbWVudCwgb3Igd2hlbiBrZWVwaW5nIGNvZGUgYXMgc291cmNlIG9mIHRydXRoKVxuICBzYXZlTWlzc2luZ1RvOiAnZmFsbGJhY2snLCAvLyAnY3VycmVudCcgfHwgJ2FsbCdcbiAgc2F2ZU1pc3NpbmdQbHVyYWxzOiB0cnVlLCAvLyB3aWxsIHNhdmUgYWxsIGZvcm1zIG5vdCBvbmx5IHNpbmd1bGFyIGtleVxuICBtaXNzaW5nS2V5SGFuZGxlcjogZmFsc2UsIC8vIGZ1bmN0aW9uKGxuZywgbnMsIGtleSwgZmFsbGJhY2tWYWx1ZSkgLT4gb3ZlcnJpZGUgaWYgcHJlZmVyIG9uIGhhbmRsaW5nXG4gIG1pc3NpbmdJbnRlcnBvbGF0aW9uSGFuZGxlcjogZmFsc2UsIC8vIGZ1bmN0aW9uKHN0ciwgbWF0Y2gpXG5cbiAgcG9zdFByb2Nlc3M6IGZhbHNlLCAvLyBzdHJpbmcgb3IgYXJyYXkgb2YgcG9zdFByb2Nlc3NvciBuYW1lc1xuICBwb3N0UHJvY2Vzc1Bhc3NSZXNvbHZlZDogZmFsc2UsIC8vIHBhc3MgcmVzb2x2ZWQgb2JqZWN0IGludG8gJ29wdGlvbnMuaTE4blJlc29sdmVkJyBmb3IgcG9zdHByb2Nlc3NvclxuICByZXR1cm5OdWxsOiBmYWxzZSwgLy8gYWxsb3dzIG51bGwgdmFsdWUgYXMgdmFsaWQgdHJhbnNsYXRpb25cbiAgcmV0dXJuRW1wdHlTdHJpbmc6IGZhbHNlLCAvLyBhbiBlbXB0eSBzdHJpbmcgZmFsbHMgYmFjayBsaWtlIGEgbWlzc2luZyB2YWx1ZVxuICByZXR1cm5PYmplY3RzOiBmYWxzZSxcbiAgam9pbkFycmF5czogZmFsc2UsIC8vIG9yIHN0cmluZyB0byBqb2luIGFycmF5XG4gIHJldHVybmVkT2JqZWN0SGFuZGxlcjogZmFsc2UsIC8vIGZ1bmN0aW9uKGtleSwgdmFsdWUsIG9wdGlvbnMpIHRyaWdnZXJlZCBpZiBrZXkgcmV0dXJucyBvYmplY3QgYnV0IHJldHVybk9iamVjdHMgaXMgc2V0IHRvIGZhbHNlXG4gIHBhcnNlTWlzc2luZ0tleUhhbmRsZXI6IGZhbHNlLCAvLyBmdW5jdGlvbihrZXkpIHBhcnNlZCBhIGtleSB0aGF0IHdhcyBub3QgZm91bmQgaW4gdCgpIGJlZm9yZSByZXR1cm5pbmdcbiAgYXBwZW5kTmFtZXNwYWNlVG9NaXNzaW5nS2V5OiBmYWxzZSxcbiAgYXBwZW5kTmFtZXNwYWNlVG9DSU1vZGU6IGZhbHNlLFxuICBvdmVybG9hZFRyYW5zbGF0aW9uT3B0aW9uSGFuZGxlcjogKGFyZ3MpID0+IHtcbiAgICBsZXQgcmV0ID0ge307XG4gICAgaWYgKHR5cGVvZiBhcmdzWzFdID09PSAnb2JqZWN0JykgcmV0ID0gYXJnc1sxXTtcbiAgICBpZiAoaXNTdHJpbmcoYXJnc1sxXSkpIHJldC5kZWZhdWx0VmFsdWUgPSBhcmdzWzFdO1xuICAgIGlmIChpc1N0cmluZyhhcmdzWzJdKSkgcmV0LnREZXNjcmlwdGlvbiA9IGFyZ3NbMl07XG4gICAgaWYgKHR5cGVvZiBhcmdzWzJdID09PSAnb2JqZWN0JyB8fCB0eXBlb2YgYXJnc1szXSA9PT0gJ29iamVjdCcpIHtcbiAgICAgIGNvbnN0IG9wdGlvbnMgPSBhcmdzWzNdIHx8IGFyZ3NbMl07XG4gICAgICBPYmplY3Qua2V5cyhvcHRpb25zKS5mb3JFYWNoKChrZXkpID0+IHtcbiAgICAgICAgcmV0W2tleV0gPSBvcHRpb25zW2tleV07XG4gICAgICB9KTtcbiAgICB9XG4gICAgcmV0dXJuIHJldDtcbiAgfSxcbiAgaW50ZXJwb2xhdGlvbjoge1xuICAgIGVzY2FwZVZhbHVlOiB0cnVlLFxuICAgIHByZWZpeDogJ3t7JyxcbiAgICBzdWZmaXg6ICd9fScsXG4gICAgZm9ybWF0U2VwYXJhdG9yOiAnLCcsXG4gICAgLy8gdW5lc2NhcGVTdWZmaXg6ICcnLFxuICAgIHVuZXNjYXBlUHJlZml4OiAnLScsXG5cbiAgICBuZXN0aW5nUHJlZml4OiAnJHQoJyxcbiAgICBuZXN0aW5nU3VmZml4OiAnKScsXG4gICAgbmVzdGluZ09wdGlvbnNTZXBhcmF0b3I6ICcsJyxcbiAgICAvLyBkZWZhdWx0VmFyaWFibGVzOiB1bmRlZmluZWQgLy8gb2JqZWN0IHRoYXQgY2FuIGhhdmUgdmFsdWVzIHRvIGludGVycG9sYXRlIG9uIC0gZXh0ZW5kcyBwYXNzZWQgaW4gaW50ZXJwb2xhdGlvbiBkYXRhXG4gICAgbWF4UmVwbGFjZXM6IDEwMDAsIC8vIG1heCByZXBsYWNlcyB0byBwcmV2ZW50IGVuZGxlc3MgbG9vcFxuICAgIHNraXBPblZhcmlhYmxlczogdHJ1ZSxcbiAgfSxcbiAgY2FjaGVJbkJ1aWx0Rm9ybWF0czogdHJ1ZSxcbn0pO1xuXG5leHBvcnQgY29uc3QgdHJhbnNmb3JtT3B0aW9ucyA9IChvcHRpb25zKSA9PiB7XG4gIC8vIGNyZWF0ZSBuYW1lc3BhY2Ugb2JqZWN0IGlmIG5hbWVzcGFjZSBpcyBwYXNzZWQgaW4gYXMgc3RyaW5nXG4gIGlmIChpc1N0cmluZyhvcHRpb25zLm5zKSkgb3B0aW9ucy5ucyA9IFtvcHRpb25zLm5zXTtcbiAgaWYgKGlzU3RyaW5nKG9wdGlvbnMuZmFsbGJhY2tMbmcpKSBvcHRpb25zLmZhbGxiYWNrTG5nID0gW29wdGlvbnMuZmFsbGJhY2tMbmddO1xuICBpZiAoaXNTdHJpbmcob3B0aW9ucy5mYWxsYmFja05TKSkgb3B0aW9ucy5mYWxsYmFja05TID0gW29wdGlvbnMuZmFsbGJhY2tOU107XG5cbiAgLy8gZXh0ZW5kIHN1cHBvcnRlZExuZ3Mgd2l0aCBjaW1vZGVcbiAgaWYgKG9wdGlvbnMuc3VwcG9ydGVkTG5ncyAmJiAhb3B0aW9ucy5zdXBwb3J0ZWRMbmdzLmluY2x1ZGVzKCdjaW1vZGUnKSkge1xuICAgIG9wdGlvbnMuc3VwcG9ydGVkTG5ncyA9IG9wdGlvbnMuc3VwcG9ydGVkTG5ncy5jb25jYXQoWydjaW1vZGUnXSk7XG4gIH1cblxuICByZXR1cm4gb3B0aW9ucztcbn07XG4iLCJpbXBvcnQgeyBMb2dnZXIgfSBmcm9tICcuL2xvZ2dlci5qcyc7XG5pbXBvcnQgRXZlbnRFbWl0dGVyIGZyb20gJy4vRXZlbnRFbWl0dGVyLmpzJztcbmltcG9ydCBSZXNvdXJjZVN0b3JlIGZyb20gJy4vUmVzb3VyY2VTdG9yZS5qcyc7XG5pbXBvcnQgVHJhbnNsYXRvciBmcm9tICcuL1RyYW5zbGF0b3IuanMnO1xuaW1wb3J0IExhbmd1YWdlVXRpbHMgZnJvbSAnLi9MYW5ndWFnZVV0aWxzLmpzJztcbmltcG9ydCBQbHVyYWxSZXNvbHZlciBmcm9tICcuL1BsdXJhbFJlc29sdmVyLmpzJztcbmltcG9ydCBJbnRlcnBvbGF0b3IgZnJvbSAnLi9JbnRlcnBvbGF0b3IuanMnO1xuaW1wb3J0IEZvcm1hdHRlciBmcm9tICcuL0Zvcm1hdHRlci5qcyc7XG5pbXBvcnQgQmFja2VuZENvbm5lY3RvciBmcm9tICcuL0JhY2tlbmRDb25uZWN0b3IuanMnO1xuaW1wb3J0IHsgZ2V0IGFzIGdldERlZmF1bHRzLCB0cmFuc2Zvcm1PcHRpb25zIH0gZnJvbSAnLi9kZWZhdWx0cy5qcyc7XG5pbXBvcnQgeyBkZWZlciwgaXNTdHJpbmcsIGNhbGxiYWNrQXBpT2YsIGlzU2FmZUxhbmd1YWdlQ29kZSB9IGZyb20gJy4vdXRpbHMuanMnO1xuaW1wb3J0IGtleXNGcm9tU2VsZWN0b3IgZnJvbSAnLi9zZWxlY3Rvci5qcyc7XG5cbmNvbnN0IG5vb3AgPSAoKSA9PiB7fVxuXG4vLyBkZWZhdWx0cyB1bmRlciB0aGUgZ2l2ZW4gb3B0aW9ucywgd2l0aCB0aGUgaW50ZXJwb2xhdGlvbiBvcHRpb25zIG1lcmdlZCBvbmUgbGV2ZWwgZGVlcFxuY29uc3Qgd2l0aERlZmF1bHRzID0gKG9wdGlvbnMpID0+IHtcbiAgY29uc3QgZGVmT3B0cyA9IGdldERlZmF1bHRzKCk7XG4gIGNvbnN0IG1lcmdlZCA9IHsgLi4uZGVmT3B0cywgLi4ub3B0aW9ucyB9O1xuICBtZXJnZWQuaW50ZXJwb2xhdGlvbiA9IHsgLi4uZGVmT3B0cy5pbnRlcnBvbGF0aW9uLCAuLi5vcHRpb25zLmludGVycG9sYXRpb24gfTsgLy8gZG8gbm90IHVzZSByZWZlcmVuY2VcbiAgaWYgKHR5cGVvZiBtZXJnZWQub3ZlcmxvYWRUcmFuc2xhdGlvbk9wdGlvbkhhbmRsZXIgIT09ICdmdW5jdGlvbicpIHtcbiAgICBtZXJnZWQub3ZlcmxvYWRUcmFuc2xhdGlvbk9wdGlvbkhhbmRsZXIgPSBkZWZPcHRzLm92ZXJsb2FkVHJhbnNsYXRpb25PcHRpb25IYW5kbGVyO1xuICB9XG4gIHJldHVybiBtZXJnZWQ7XG59O1xuXG4vLyBUaGUgbGFuZ3VhZ2UgY29kZXMgdGhlIHVzZXIgY29uZmlndXJlZCBhdCBpbml0KCkgKHN1cHBvcnRlZExuZ3MsIGEgZmFsbGJhY2tMbmcgdGhhdCBpcyBub3QgYSBmdW5jdGlvbixcbi8vIHByZWxvYWQsIHRoZSBsYW5ndWFnZXMgaW4gcmVzb3VyY2VzKTogY2hhbmdlTGFuZ3VhZ2UoKSwgbG9hZExhbmd1YWdlcygpLCBsb2FkUmVzb3VyY2VzKCkgYW5kIHJlbG9hZFJlc291cmNlcygpXG4vLyB0YWtlIHRoZW0gd2hhdGV2ZXIgdGhlaXIgc2hhcGUsIGFuZCBsb2FkTGFuZ3VhZ2VzKCkga2VlcHMgdGhlbSBpbiBwcmVsb2FkLlxuLy8gVGFrZW4gZnJvbSB0aGUgb3B0aW9ucyBhcyBwYXNzZWQsIHNvIG5laXRoZXIgbG9hZExhbmd1YWdlcygpIChpdCBleHRlbmRzIHByZWxvYWQpIG5vciBhZGRlZCByZXNvdXJjZXMsIG5vclxuLy8gYSBmYWxsYmFja0xuZyBmdW5jdGlvbiB0aGF0IHJldHVybnMgdGhlIGNvZGUgaXQgZ2V0cywgY2FuIG1ha2UgYW4gb3V0c2lkZSBjb2RlIGNvdW50IGFzIGNvbmZpZ3VyZWQuXG5jb25zdCBjb25maWd1cmVkTGFuZ3VhZ2VDb2RlcyA9IChvcHRpb25zKSA9PiB7XG4gIGNvbnN0IGNvZGVzID0gW10uY29uY2F0KG9wdGlvbnMuc3VwcG9ydGVkTG5ncyB8fCBbXSwgb3B0aW9ucy5wcmVsb2FkIHx8IFtdKTtcbiAgY29kZXMucHVzaCguLi5PYmplY3Qua2V5cyhvcHRpb25zLnJlc291cmNlcyB8fCB7fSkpO1xuICBjb25zdCBmYWxsYmFja0xuZyA9IG9wdGlvbnMuZmFsbGJhY2tMbmc7XG4gIGlmIChpc1N0cmluZyhmYWxsYmFja0xuZykgfHwgQXJyYXkuaXNBcnJheShmYWxsYmFja0xuZykpIGNvZGVzLnB1c2goLi4uW10uY29uY2F0KGZhbGxiYWNrTG5nKSk7XG4gIGVsc2UgaWYgKGZhbGxiYWNrTG5nICYmIHR5cGVvZiBmYWxsYmFja0xuZyA9PT0gJ29iamVjdCcpIHtcbiAgICBPYmplY3Qua2V5cyhmYWxsYmFja0xuZykuZm9yRWFjaCgoY29kZSkgPT4ge1xuICAgICAgaWYgKGNvZGUgIT09ICdkZWZhdWx0JykgY29kZXMucHVzaChjb2RlKTtcbiAgICAgIGNvZGVzLnB1c2goLi4uW10uY29uY2F0KGZhbGxiYWNrTG5nW2NvZGVdKSk7XG4gICAgfSk7XG4gIH1cbiAgcmV0dXJuIGNvZGVzO1xufTtcblxuLy8gQSBjb2RlIGZyb20gbG5nLCBjaGFuZ2VMYW5ndWFnZSgpLCBhIGRldGVjdG9yLCBsb2FkTGFuZ3VhZ2VzKCksIGxvYWRSZXNvdXJjZXMoKSBvciByZWxvYWRSZXNvdXJjZXMoKSB3aXRoXG4vLyBhbm90aGVyIHNoYXBlIHRoYW4gaXNTYWZlTGFuZ3VhZ2VDb2RlKCkgYWxsb3dzIGlzIHJlZnVzZWQgdW5sZXNzIGl0IGlzIGNvbmZpZ3VyZWQ6IGFwcHMgcHV0IHRoZSBsYW5ndWFnZSBpbnRvXG4vLyA8aHRtbCBsYW5nPiwgVVJMcyBhbmQgZmlsZSBwYXRocy5cbmNvbnN0IGlzUmVmdXNlZExhbmd1YWdlQ29kZSA9IChpMThuLCBjb2RlKSA9PiB7XG4gIGlmICghaXNTdHJpbmcoY29kZSkgfHwgaXNTYWZlTGFuZ3VhZ2VDb2RlKGNvZGUpIHx8IGkxOG4uY29uZmlndXJlZExuZ3M/Lmhhcyhjb2RlKSkgcmV0dXJuIGZhbHNlO1xuICBpMThuLmxvZ2dlci5vbmNlKFxuICAgIGBsbmc6JHtjb2RlfWAsXG4gICAgJ3dhcm4nLFxuICAgIGByZWZ1c2VkIHRoZSBsYW5ndWFnZSBjb2RlICcke2NvZGUuc2xpY2UoMCwgNjQpfScgZnJvbSBsbmcsIGNoYW5nZUxhbmd1YWdlKCksIHRoZSBsYW5ndWFnZSBkZXRlY3RvciwgbG9hZExhbmd1YWdlcygpLCBsb2FkUmVzb3VyY2VzKCkgb3IgcmVsb2FkUmVzb3VyY2VzKCk6IGl0IGlzIG5vdCBjb25maWd1cmVkIGFuZCBoYXMgb3RoZXIgY2hhcmFjdGVycyB0aGFuIGxldHRlcnMsIGRpZ2l0cywgJy0nLCAnXycsICdAJyBhbmQgJy4nIChvciAnLi4nLCBvciBtb3JlIHRoYW4gMTI4KS4gTGlzdCBpdCBpbiBzdXBwb3J0ZWRMbmdzIHRvIHVzZSBpdGAsXG4gICk7XG4gIHJldHVybiB0cnVlO1xufTtcblxuLy8gbG9hZExhbmd1YWdlcygpIGFkZHMgdGhlIGNvZGVzIGl0IGdldHMgdG8gcHJlbG9hZCwgYW5kIGNvZGVzIGNhbiBjb21lIGZyb20gcmVxdWVzdHM6IG9ubHkgdGhlIG1vc3QgcmVjZW50XG4vLyBjb2RlcyBpdCBhZGRlZCBzdGF5LCBsaWtlIHRoZSBmYWlsZWQgbG9hZHMgaW4gdGhlIEJhY2tlbmRDb25uZWN0b3IuIFRoZSBjb2RlcyBpbml0KCkgZ290IGFsd2F5cyBzdGF5LlxuY29uc3QgbWF4QWRkZWRMYW5ndWFnZXMgPSAxMDAwO1xuXG5jb25zdCBrZWVwUmVjZW50QWRkZWRMYW5ndWFnZXMgPSAoaTE4biwgcHJlbG9hZCkgPT4ge1xuICBjb25zdCBhZGRlZCA9IHByZWxvYWQuZmlsdGVyKChjb2RlKSA9PiAhaTE4bi5jb25maWd1cmVkTG5ncz8uaGFzKGNvZGUpKTtcbiAgaWYgKGFkZGVkLmxlbmd0aCA8PSBtYXhBZGRlZExhbmd1YWdlcykgcmV0dXJuIHByZWxvYWQ7XG4gIGNvbnN0IGRyb3BwZWQgPSBuZXcgU2V0KGFkZGVkLnNsaWNlKDAsIGFkZGVkLmxlbmd0aCAtIG1heEFkZGVkTGFuZ3VhZ2VzKSk7XG4gIHJldHVybiBwcmVsb2FkLmZpbHRlcigoY29kZSkgPT4gIWRyb3BwZWQuaGFzKGNvZGUpKTtcbn07XG5cbi8vIEFkZHMgYSBsYW5ndWFnZSBhbmQgdGhlIGxhbmd1YWdlcyBpdCBmYWxscyBiYWNrIHRvLCBvbmNlIGVhY2ggYW5kIHdpdGhvdXQgY2ltb2RlLCB0byB0aGUgbGlzdCB0byBsb2FkLlxuY29uc3QgYXBwZW5kSGllcmFyY2h5ID0gKGkxOG4sIHRvTG9hZCwgbG5nKSA9PiB7XG4gIGlmICghbG5nIHx8IGxuZyA9PT0gJ2NpbW9kZScpIHJldHVybjtcbiAgaTE4bi5zZXJ2aWNlcy5sYW5ndWFnZVV0aWxzLnRvUmVzb2x2ZUhpZXJhcmNoeShsbmcpLmZvckVhY2goKGwpID0+IHtcbiAgICBpZiAobCAhPT0gJ2NpbW9kZScgJiYgIXRvTG9hZC5pbmNsdWRlcyhsKSkgdG9Mb2FkLnB1c2gobCk7XG4gIH0pO1xufTtcblxuLy8gQmluZHMgdGhlIG1lbWJlciBmdW5jdGlvbnMgb2YgdGhlIGdpdmVuIGNsYXNzIGluc3RhbmNlIHNvIHRoYXQgdGhleSBjYW4gYmVcbi8vIGRlc3RydWN0dXJlZCBvciB1c2VkIGFzIGNhbGxiYWNrcy5cbmNvbnN0IGJpbmRNZW1iZXJGdW5jdGlvbnMgPSAoaW5zdCkgPT4ge1xuICBjb25zdCBtZW1zID0gT2JqZWN0LmdldE93blByb3BlcnR5TmFtZXMoT2JqZWN0LmdldFByb3RvdHlwZU9mKGluc3QpKVxuICBtZW1zLmZvckVhY2goKG1lbSkgPT4ge1xuICAgIGlmICh0eXBlb2YgaW5zdFttZW1dID09PSAnZnVuY3Rpb24nKSB7XG4gICAgICBpbnN0W21lbV0gPSBpbnN0W21lbV0uYmluZChpbnN0KVxuICAgIH1cbiAgfSlcbn1cblxuY2xhc3MgSTE4biBleHRlbmRzIEV2ZW50RW1pdHRlciB7XG4gIGNvbnN0cnVjdG9yKG9wdGlvbnMgPSB7fSwgY2FsbGJhY2spIHtcbiAgICBzdXBlcigpO1xuXG4gICAgLy8gdGhlIG9wdGlvbnMgYXMgdGhlIHVzZXIgcGFzc2VkIHRoZW0sIHRvIHRlbGwgXCJub3Qgc2V0XCIgZnJvbSBhIGRlZmF1bHQ7IHRoaXMub3B0aW9ucyBoYXMgdGhlXG4gICAgLy8gZGVmYXVsdHMgbWVyZ2VkIGluIGZyb20gdGhlIHN0YXJ0LCBzbyBnZXRGaXhlZFQoKSBhbmQgdGhlIG9wdGlvbnMgd29yayBiZWZvcmUgaW5pdCgpXG4gICAgdGhpcy51c2VyT3B0aW9ucyA9IHRyYW5zZm9ybU9wdGlvbnMob3B0aW9ucyk7XG4gICAgdGhpcy5vcHRpb25zID0gd2l0aERlZmF1bHRzKHRoaXMudXNlck9wdGlvbnMpO1xuICAgIC8vIHBvc3QtcHJvY2Vzc29ycyByZWdpc3RlcmVkIHdpdGggdXNlKCk7IGEgY2xvbmUncyByZWdpc3RyeSBpbmhlcml0cyBpdHMgcGFyZW50J3NcbiAgICB0aGlzLnNlcnZpY2VzID0geyBwb3N0UHJvY2Vzc29yczogT2JqZWN0LmNyZWF0ZShudWxsKSB9O1xuICAgIC8vIGVhY2ggaW5zdGFuY2UgbG9ncyB0aHJvdWdoIGl0cyBvd24gbG9nZ2VyIChhIGNsb25lIHRocm91Z2ggaXRzIHBhcmVudCdzKTsgaW5pdCgpIHNldHMgaXQgdXAgYWdhaW5cbiAgICAvLyB3aXRoIHRoZSBsb2dnZXIgbW9kdWxlLCB1bnRpbCB0aGVuIGl0IGxvZ3MgdG8gdGhlIGNvbnNvbGUgd2l0aCB0aGUgb3B0aW9ucyBnaXZlbiBoZXJlXG4gICAgdGhpcy5sb2dnZXIgPSBuZXcgTG9nZ2VyKG51bGwsIHRoaXMub3B0aW9ucyk7XG4gICAgdGhpcy5tb2R1bGVzID0geyBleHRlcm5hbDogW10gfTtcblxuICAgIGJpbmRNZW1iZXJGdW5jdGlvbnModGhpcyk7XG5cbiAgICBpZiAoY2FsbGJhY2sgJiYgIXRoaXMuaXNJbml0aWFsaXplZCAmJiAhb3B0aW9ucy5pc0Nsb25lKSB7XG4gICAgICAvLyBodHRwczovL2dpdGh1Yi5jb20vaTE4bmV4dC9pMThuZXh0L2lzc3Vlcy84NzlcbiAgICAgIC8vIHRoZSB1c2VyJ3Mgb3duIGluaXRBc3luYzogdGhlIGRlZmF1bHRzIG1lcmdlZCBhYm92ZSBhbHdheXMgaGF2ZSBpdCB0cnVlXG4gICAgICBpZiAoIXRoaXMudXNlck9wdGlvbnMuaW5pdEFzeW5jKSB7XG4gICAgICAgIHRoaXMuaW5pdChvcHRpb25zLCBjYWxsYmFjayk7XG4gICAgICAgIHJldHVybiB0aGlzO1xuICAgICAgfVxuICAgICAgc2V0VGltZW91dCgoKSA9PiB7XG4gICAgICAgIHRoaXMuaW5pdChvcHRpb25zLCBjYWxsYmFjayk7XG4gICAgICB9LCAwKTtcbiAgICB9XG4gIH1cblxuICBpbml0KG9wdGlvbnMgPSB7fSwgY2FsbGJhY2spIHtcbiAgICB0aGlzLmlzSW5pdGlhbGl6aW5nID0gdHJ1ZTtcbiAgICBpZiAodHlwZW9mIG9wdGlvbnMgPT09ICdmdW5jdGlvbicpIHtcbiAgICAgIGNhbGxiYWNrID0gb3B0aW9ucztcbiAgICAgIG9wdGlvbnMgPSB7fTtcbiAgICB9XG5cbiAgICBpZiAob3B0aW9ucy5kZWZhdWx0TlMgPT0gbnVsbCAmJiBvcHRpb25zLm5zKSB7XG4gICAgICBpZiAoaXNTdHJpbmcob3B0aW9ucy5ucykpIHtcbiAgICAgICAgb3B0aW9ucy5kZWZhdWx0TlMgPSBvcHRpb25zLm5zO1xuICAgICAgfSBlbHNlIGlmICghb3B0aW9ucy5ucy5pbmNsdWRlcygndHJhbnNsYXRpb24nKSkge1xuICAgICAgICBvcHRpb25zLmRlZmF1bHROUyA9IG9wdGlvbnMubnNbMF07XG4gICAgICB9XG4gICAgfVxuXG4gICAgdHJhbnNmb3JtT3B0aW9ucyhvcHRpb25zKTtcbiAgICAvLyB3aGF0IHRoZSB1c2VyIHNldCwgaW4gY3JlYXRlSW5zdGFuY2UoKSBvciBoZXJlXG4gICAgY29uc3QgdXNlck9wdGlvbnMgPSB7IC4uLnRoaXMudXNlck9wdGlvbnMsIC4uLm9wdGlvbnMgfTtcbiAgICB0aGlzLm9wdGlvbnMgPSB3aXRoRGVmYXVsdHMoeyAuLi50aGlzLm9wdGlvbnMsIC4uLm9wdGlvbnMgfSk7XG4gICAgaWYgKHVzZXJPcHRpb25zLmtleVNlcGFyYXRvciAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICB0aGlzLm9wdGlvbnMudXNlckRlZmluZWRLZXlTZXBhcmF0b3IgPSB1c2VyT3B0aW9ucy5rZXlTZXBhcmF0b3I7XG4gICAgfVxuICAgIGlmICh1c2VyT3B0aW9ucy5uc1NlcGFyYXRvciAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICB0aGlzLm9wdGlvbnMudXNlckRlZmluZWROc1NlcGFyYXRvciA9IHVzZXJPcHRpb25zLm5zU2VwYXJhdG9yO1xuICAgIH1cbiAgICAvLyBhIGNsb25lIGdldHMgaXRzIHBhcmVudCdzIGZyb20gY2xvbmVJbnN0YW5jZSgpLCB3aXRoIGl0cyBvd24gb3B0aW9ucyBhZGRlZCB0aGVyZTogaXRzIGluaXQoKSBvcHRpb25zXG4gICAgLy8gYXJlIHRoZSBwYXJlbnQncywgd2hvc2UgaW5saW5lIHJlc291cmNlcyBhcmUgdGhlIGxpdmUgc3RvcmVcbiAgICBpZiAoIXRoaXMub3B0aW9ucy5pc0Nsb25lKSB7XG4gICAgICB0aGlzLmNvbmZpZ3VyZWRMbmdzID0gbmV3IFNldChbXG4gICAgICAgIC4uLih0aGlzLmNvbmZpZ3VyZWRMbmdzIHx8IFtdKSxcbiAgICAgICAgLi4uY29uZmlndXJlZExhbmd1YWdlQ29kZXModXNlck9wdGlvbnMpLFxuICAgICAgXSk7XG4gICAgfVxuXG4gICAgY29uc3QgY3JlYXRlQ2xhc3NPbkRlbWFuZCA9IChDbGFzc09yT2JqZWN0KSA9PiB7XG4gICAgICBpZiAoIUNsYXNzT3JPYmplY3QpIHJldHVybiBudWxsO1xuICAgICAgaWYgKHR5cGVvZiBDbGFzc09yT2JqZWN0ID09PSAnZnVuY3Rpb24nKSByZXR1cm4gbmV3IENsYXNzT3JPYmplY3QoKTtcbiAgICAgIHJldHVybiBDbGFzc09yT2JqZWN0O1xuICAgIH1cblxuICAgIC8vIGluaXQgc2VydmljZXNcbiAgICBpZiAoIXRoaXMub3B0aW9ucy5pc0Nsb25lKSB7XG4gICAgICB0aGlzLmxvZ2dlci5pbml0KGNyZWF0ZUNsYXNzT25EZW1hbmQodGhpcy5tb2R1bGVzLmxvZ2dlciksIHRoaXMub3B0aW9ucyk7XG4gICAgICBjb25zdCB7IGxvZ2dlciB9ID0gdGhpcztcbiAgICAgIHRoaXMucGVuZGluZ1dhcm5pbmdzPy5mb3JFYWNoKChtc2cpID0+IHRoaXMubG9nZ2VyLndhcm4obXNnKSk7XG4gICAgICB0aGlzLnBlbmRpbmdXYXJuaW5ncyA9IHVuZGVmaW5lZDtcblxuICAgICAgbGV0IGZvcm1hdHRlcjtcbiAgICAgIGlmICh0aGlzLm1vZHVsZXMuZm9ybWF0dGVyKSB7XG4gICAgICAgIGZvcm1hdHRlciA9IHRoaXMubW9kdWxlcy5mb3JtYXR0ZXI7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBmb3JtYXR0ZXIgPSBGb3JtYXR0ZXI7XG4gICAgICB9XG5cbiAgICAgIGNvbnN0IGx1ID0gbmV3IExhbmd1YWdlVXRpbHModGhpcy5vcHRpb25zLCBsb2dnZXIpO1xuXG4gICAgICAvLyBpZiAodGhpcy5vcHRpb25zLnJlc291cmNlcykge1xuICAgICAgLy8gICBPYmplY3Qua2V5cyh0aGlzLm9wdGlvbnMucmVzb3VyY2VzKS5mb3JFYWNoKChsbmcpID0+IHtcbiAgICAgIC8vICAgICBjb25zdCBmTG5nID0gbHUuZm9ybWF0TGFuZ3VhZ2VDb2RlKGxuZyk7XG4gICAgICAvLyAgICAgaWYgKGZMbmcgIT09IGxuZykge1xuICAgICAgLy8gICAgICAgdGhpcy5vcHRpb25zLnJlc291cmNlc1tmTG5nXSA9IHRoaXMub3B0aW9ucy5yZXNvdXJjZXNbbG5nXTtcbiAgICAgIC8vICAgICAgIGRlbGV0ZSB0aGlzLm9wdGlvbnMucmVzb3VyY2VzW2xuZ107XG4gICAgICAvLyAgICAgICB0aGlzLmxvZ2dlci53YXJuKGBpbml0OiBsbmcgaW4gcmVzb3VyY2UgaXMgbm90IHZhbGlkLCBtYXBwaW5nICR7bG5nfSB0byAke2ZMbmd9YCk7XG4gICAgICAvLyAgICAgfVxuICAgICAgLy8gICB9KVxuICAgICAgLy8gfVxuXG4gICAgICB0aGlzLnN0b3JlID0gbmV3IFJlc291cmNlU3RvcmUodGhpcy5vcHRpb25zLnJlc291cmNlcywgdGhpcy5vcHRpb25zLCBsb2dnZXIpO1xuXG4gICAgICBjb25zdCBzID0gdGhpcy5zZXJ2aWNlcztcbiAgICAgIHMubG9nZ2VyID0gbG9nZ2VyO1xuICAgICAgcy5yZXNvdXJjZVN0b3JlID0gdGhpcy5zdG9yZTtcbiAgICAgIHMubGFuZ3VhZ2VVdGlscyA9IGx1O1xuICAgICAgcy5wbHVyYWxSZXNvbHZlciA9IG5ldyBQbHVyYWxSZXNvbHZlcihsdSwgeyBwcmVwZW5kOiB0aGlzLm9wdGlvbnMucGx1cmFsU2VwYXJhdG9yIH0sIGxvZ2dlcik7XG5cbiAgICAgIGlmIChmb3JtYXR0ZXIpIHtcbiAgICAgICAgcy5mb3JtYXR0ZXIgPSBjcmVhdGVDbGFzc09uRGVtYW5kKGZvcm1hdHRlcik7XG4gICAgICAgIGlmIChzLmZvcm1hdHRlci5pbml0KSBzLmZvcm1hdHRlci5pbml0KHMsIHRoaXMub3B0aW9ucyk7XG4gICAgICAgIHRoaXMub3B0aW9ucy5pbnRlcnBvbGF0aW9uLmZvcm1hdCA9IHMuZm9ybWF0dGVyLmZvcm1hdC5iaW5kKHMuZm9ybWF0dGVyKTtcbiAgICAgIH1cblxuICAgICAgcy5pbnRlcnBvbGF0b3IgPSBuZXcgSW50ZXJwb2xhdG9yKHRoaXMub3B0aW9ucywgbG9nZ2VyKTtcbiAgICAgIHMudXRpbHMgPSB7XG4gICAgICAgIGhhc0xvYWRlZE5hbWVzcGFjZTogdGhpcy5oYXNMb2FkZWROYW1lc3BhY2UuYmluZCh0aGlzKSxcbiAgICAgICAgLy8gbGV0cyBhIGJhY2tlbmQgcmVmcmVzaCBpdHMgYnVuZGxlcyAocmVsb2FkSW50ZXJ2YWwpIHdpdGhvdXQgZHJpdmluZyB0aGUgYmFja2VuZENvbm5lY3RvclxuICAgICAgICByZWxvYWRSZXNvdXJjZXM6IHRoaXMucmVsb2FkUmVzb3VyY2VzLmJpbmQodGhpcylcbiAgICAgIH07XG5cbiAgICAgIHMuYmFja2VuZENvbm5lY3RvciA9IG5ldyBCYWNrZW5kQ29ubmVjdG9yKFxuICAgICAgICBjcmVhdGVDbGFzc09uRGVtYW5kKHRoaXMubW9kdWxlcy5iYWNrZW5kKSxcbiAgICAgICAgcy5yZXNvdXJjZVN0b3JlLFxuICAgICAgICBzLFxuICAgICAgICB0aGlzLm9wdGlvbnMsXG4gICAgICApO1xuICAgICAgLy8gcGlwZSBldmVudHMgZnJvbSBiYWNrZW5kQ29ubmVjdG9yXG4gICAgICBzLmJhY2tlbmRDb25uZWN0b3Iub24oJyonLCAoZXZlbnQsIC4uLmFyZ3MpID0+IHtcbiAgICAgICAgdGhpcy5lbWl0KGV2ZW50LCAuLi5hcmdzKTtcbiAgICAgIH0pO1xuXG4gICAgICBpZiAodGhpcy5tb2R1bGVzLmxhbmd1YWdlRGV0ZWN0b3IpIHtcbiAgICAgICAgcy5sYW5ndWFnZURldGVjdG9yID0gY3JlYXRlQ2xhc3NPbkRlbWFuZCh0aGlzLm1vZHVsZXMubGFuZ3VhZ2VEZXRlY3Rvcik7XG4gICAgICAgIGlmIChzLmxhbmd1YWdlRGV0ZWN0b3IuaW5pdCkgcy5sYW5ndWFnZURldGVjdG9yLmluaXQocywgdGhpcy5vcHRpb25zLmRldGVjdGlvbiwgdGhpcy5vcHRpb25zKTtcbiAgICAgICAgaWYgKHMubGFuZ3VhZ2VEZXRlY3Rvci5hc3luYyAmJiBjYWxsYmFja0FwaU9mKHMubGFuZ3VhZ2VEZXRlY3RvcikgPT09IHVuZGVmaW5lZCkge1xuICAgICAgICAgIHRoaXMubG9nZ2VyLmRlcHJlY2F0ZShcbiAgICAgICAgICAgICdsYW5ndWFnZURldGVjdG9yOiBzZXQgY2FsbGJhY2tBcGkgdG8gZGVjbGFyZSBob3cgdGhlIGFzeW5jIGRldGVjdCgpIGFuc3dlcnMgKHRydWU6IGRldGVjdChjYWxsYmFjayk7IGZhbHNlOiBkZXRlY3QoKSByZXR1cm5zIGEgcHJvbWlzZSk7IGd1ZXNzaW5nIGl0IGZyb20gdGhlIG51bWJlciBvZiBwYXJhbWV0ZXJzIGlzIGRlcHJlY2F0ZWQnLFxuICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgaWYgKHRoaXMubW9kdWxlcy5pMThuRm9ybWF0KSB7XG4gICAgICAgIHMuaTE4bkZvcm1hdCA9IGNyZWF0ZUNsYXNzT25EZW1hbmQodGhpcy5tb2R1bGVzLmkxOG5Gb3JtYXQpO1xuICAgICAgICBpZiAocy5pMThuRm9ybWF0LmluaXQpIHMuaTE4bkZvcm1hdC5pbml0KHRoaXMpO1xuICAgICAgfVxuXG4gICAgICB0aGlzLnRyYW5zbGF0b3IgPSBuZXcgVHJhbnNsYXRvcih0aGlzLnNlcnZpY2VzLCB0aGlzLm9wdGlvbnMpO1xuICAgICAgLy8gcGlwZSBldmVudHMgZnJvbSB0cmFuc2xhdG9yXG4gICAgICB0aGlzLnRyYW5zbGF0b3Iub24oJyonLCAoZXZlbnQsIC4uLmFyZ3MpID0+IHtcbiAgICAgICAgdGhpcy5lbWl0KGV2ZW50LCAuLi5hcmdzKTtcbiAgICAgIH0pO1xuXG4gICAgICB0aGlzLm1vZHVsZXMuZXh0ZXJuYWwuZm9yRWFjaChtID0+IHtcbiAgICAgICAgaWYgKG0uaW5pdCkgbS5pbml0KHRoaXMpO1xuICAgICAgfSk7XG4gICAgfVxuXG4gICAgdGhpcy5mb3JtYXQgPSB0aGlzLm9wdGlvbnMuaW50ZXJwb2xhdGlvbi5mb3JtYXQ7XG4gICAgaWYgKCFjYWxsYmFjaykgY2FsbGJhY2sgPSBub29wO1xuXG4gICAgaWYgKHRoaXMub3B0aW9ucy5mYWxsYmFja0xuZyAmJiAhdGhpcy5zZXJ2aWNlcy5sYW5ndWFnZURldGVjdG9yICYmICF0aGlzLm9wdGlvbnMubG5nKSB7XG4gICAgICBjb25zdCBjb2RlcyA9IHRoaXMuc2VydmljZXMubGFuZ3VhZ2VVdGlscy5nZXRGYWxsYmFja0NvZGVzKHRoaXMub3B0aW9ucy5mYWxsYmFja0xuZylcbiAgICAgIGlmIChjb2Rlcy5sZW5ndGggPiAwICYmIGNvZGVzWzBdICE9PSAnZGV2JykgdGhpcy5vcHRpb25zLmxuZyA9IGNvZGVzWzBdXG4gICAgfVxuICAgIGlmICghdGhpcy5zZXJ2aWNlcy5sYW5ndWFnZURldGVjdG9yICYmICF0aGlzLm9wdGlvbnMubG5nKSB7XG4gICAgICB0aGlzLmxvZ2dlci53YXJuKCdpbml0OiBubyBsYW5ndWFnZURldGVjdG9yIGlzIHVzZWQgYW5kIG5vIGxuZyBpcyBkZWZpbmVkJyk7XG4gICAgfVxuXG4gICAgLy8gYXBwZW5kIGFwaVxuICAgIGNvbnN0IHN0b3JlQXBpID0gW1xuICAgICAgJ2dldFJlc291cmNlJyxcbiAgICAgICdoYXNSZXNvdXJjZUJ1bmRsZScsXG4gICAgICAnZ2V0UmVzb3VyY2VCdW5kbGUnLFxuICAgICAgJ2dldERhdGFCeUxhbmd1YWdlJyxcbiAgICBdO1xuICAgIHN0b3JlQXBpLmZvckVhY2goZmNOYW1lID0+IHtcbiAgICAgIHRoaXNbZmNOYW1lXSA9ICguLi5hcmdzKSA9PiB0aGlzLnN0b3JlW2ZjTmFtZV0oLi4uYXJncyk7XG4gICAgfSk7XG4gICAgY29uc3Qgc3RvcmVBcGlDaGFpbmVkID0gW1xuICAgICAgJ2FkZFJlc291cmNlJyxcbiAgICAgICdhZGRSZXNvdXJjZXMnLFxuICAgICAgJ2FkZFJlc291cmNlQnVuZGxlJyxcbiAgICAgICdyZW1vdmVSZXNvdXJjZUJ1bmRsZScsXG4gICAgXTtcbiAgICBzdG9yZUFwaUNoYWluZWQuZm9yRWFjaChmY05hbWUgPT4ge1xuICAgICAgdGhpc1tmY05hbWVdID0gKC4uLmFyZ3MpID0+IHtcbiAgICAgICAgdGhpcy5zdG9yZVtmY05hbWVdKC4uLmFyZ3MpO1xuICAgICAgICByZXR1cm4gdGhpcztcbiAgICAgIH07XG4gICAgfSk7XG5cbiAgICBjb25zdCBkZWZlcnJlZCA9IGRlZmVyKCk7XG5cbiAgICBjb25zdCBsb2FkID0gKCkgPT4ge1xuICAgICAgY29uc3QgZmluaXNoID0gKGVyciwgdCkgPT4ge1xuICAgICAgICB0aGlzLmlzSW5pdGlhbGl6aW5nID0gZmFsc2U7XG4gICAgICAgIGlmICh0aGlzLmlzSW5pdGlhbGl6ZWQgJiYgIXRoaXMuaW5pdGlhbGl6ZWRTdG9yZU9uY2UpIHRoaXMubG9nZ2VyLndhcm4oJ2luaXQ6IGkxOG5leHQgaXMgYWxyZWFkeSBpbml0aWFsaXplZC4gWW91IHNob3VsZCBjYWxsIGluaXQganVzdCBvbmNlIScpO1xuICAgICAgICB0aGlzLmlzSW5pdGlhbGl6ZWQgPSB0cnVlO1xuICAgICAgICBpZiAoIXRoaXMub3B0aW9ucy5pc0Nsb25lKSB0aGlzLmxvZ2dlci5sb2coJ2luaXRpYWxpemVkJywgdGhpcy5vcHRpb25zKTtcbiAgICAgICAgdGhpcy5lbWl0KCdpbml0aWFsaXplZCcsIHRoaXMub3B0aW9ucyk7XG5cbiAgICAgICAgZGVmZXJyZWQucmVzb2x2ZSh0KTsgLy8gbm90IHJlamVjdGluZyBvbiBlcnIgKGFzIGVyciBpcyBvbmx5IGEgbG9hZGluZyB0cmFuc2xhdGlvbiBmYWlsZWQgd2FybmluZylcbiAgICAgICAgY2FsbGJhY2soZXJyLCB0KTtcbiAgICAgIH07XG4gICAgICAvLyBmaXggZm9yIHVzZSBjYXNlcyB3aGVuIGNhbGxpbmcgY2hhbmdlTGFuZ3VhZ2UgYmVmb3JlIGZpbmlzaGVkIHRvIGluaXRpYWxpemVkIChpLmUuIGh0dHBzOi8vZ2l0aHViLmNvbS9pMThuZXh0L2kxOG5leHQvaXNzdWVzLzE1NTIpXG4gICAgICAvLyBhbHNvIGNvdmVycyBjbG9uZUluc3RhbmNlIHJhY2Ugd2hlcmUgZGVmZXJyZWQgbG9hZCgpIHdvdWxkIG92ZXJ3cml0ZSBhIHBlbmRpbmcgY2hhbmdlTGFuZ3VhZ2UgKGh0dHBzOi8vZ2l0aHViLmNvbS9pMThuZXh0L2kxOG5leHQvaXNzdWVzLzI0MjIpXG4gICAgICBpZiAoKHRoaXMubGFuZ3VhZ2VzIHx8IHRoaXMuaXNMYW5ndWFnZUNoYW5naW5nVG8pICYmICF0aGlzLmlzSW5pdGlhbGl6ZWQpIHJldHVybiBmaW5pc2gobnVsbCwgdGhpcy50LmJpbmQodGhpcykpO1xuICAgICAgdGhpcy5jaGFuZ2VMYW5ndWFnZSh0aGlzLm9wdGlvbnMubG5nLCBmaW5pc2gpO1xuICAgIH07XG5cbiAgICBpZiAodGhpcy5vcHRpb25zLnJlc291cmNlcyB8fCAhdGhpcy5vcHRpb25zLmluaXRBc3luYykge1xuICAgICAgbG9hZCgpO1xuICAgIH0gZWxzZSB7XG4gICAgICBzZXRUaW1lb3V0KGxvYWQsIDApO1xuICAgIH1cblxuICAgIHJldHVybiBkZWZlcnJlZDtcbiAgfVxuXG4gIGxvYWRSZXNvdXJjZXMobGFuZ3VhZ2UsIGNhbGxiYWNrID0gbm9vcCkge1xuICAgIGxldCB1c2VkQ2FsbGJhY2sgPSBjYWxsYmFjaztcbiAgICAvLyBhIHJlZnVzZWQgY29kZSBpcyBub3QgcmVhZDogdGhlIGN1cnJlbnQgbGFuZ3VhZ2UgaXMgbG9hZGVkIGluc3RlYWQsIGFzIHdpdGhvdXQgYSBsYW5ndWFnZVxuICAgIGNvbnN0IHVzZWRMbmcgPSBpc1N0cmluZyhsYW5ndWFnZSkgJiYgIWlzUmVmdXNlZExhbmd1YWdlQ29kZSh0aGlzLCBsYW5ndWFnZSkgPyBsYW5ndWFnZSA6IHRoaXMubGFuZ3VhZ2U7XG4gICAgaWYgKHR5cGVvZiBsYW5ndWFnZSA9PT0gJ2Z1bmN0aW9uJykgdXNlZENhbGxiYWNrID0gbGFuZ3VhZ2U7XG5cbiAgICBpZiAoIXRoaXMub3B0aW9ucy5yZXNvdXJjZXMgfHwgdGhpcy5vcHRpb25zLnBhcnRpYWxCdW5kbGVkTGFuZ3VhZ2VzKSB7XG4gICAgICBpZiAodXNlZExuZz8udG9Mb3dlckNhc2UoKSA9PT0gJ2NpbW9kZScgJiYgKCF0aGlzLm9wdGlvbnMucHJlbG9hZCB8fCB0aGlzLm9wdGlvbnMucHJlbG9hZC5sZW5ndGggPT09IDApKSByZXR1cm4gdXNlZENhbGxiYWNrKCk7IC8vIGF2b2lkIGxvYWRpbmcgcmVzb3VyY2VzIGZvciBjaW1vZGVcblxuICAgICAgY29uc3QgdG9Mb2FkID0gW107XG5cbiAgICAgIGNvbnN0IGFwcGVuZCA9IChsbmcpID0+IGFwcGVuZEhpZXJhcmNoeSh0aGlzLCB0b0xvYWQsIGxuZyk7XG5cbiAgICAgIGlmICghdXNlZExuZykge1xuICAgICAgICAvLyBhdCBsZWFzdCBsb2FkIGZhbGxiYWNrcyBpbiB0aGlzIGNhc2VcbiAgICAgICAgY29uc3QgZmFsbGJhY2tzID0gdGhpcy5zZXJ2aWNlcy5sYW5ndWFnZVV0aWxzLmdldEZhbGxiYWNrQ29kZXModGhpcy5vcHRpb25zLmZhbGxiYWNrTG5nKTtcbiAgICAgICAgZmFsbGJhY2tzLmZvckVhY2gobCA9PiBhcHBlbmQobCkpO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgYXBwZW5kKHVzZWRMbmcpO1xuICAgICAgfVxuXG4gICAgICB0aGlzLm9wdGlvbnMucHJlbG9hZD8uZm9yRWFjaD8uKGwgPT4gYXBwZW5kKGwpKTtcblxuICAgICAgdGhpcy5zZXJ2aWNlcy5iYWNrZW5kQ29ubmVjdG9yLmxvYWQodG9Mb2FkLCB0aGlzLm9wdGlvbnMubnMsIChlKSA9PiB7XG4gICAgICAgIGlmICghZSAmJiAhdGhpcy5yZXNvbHZlZExhbmd1YWdlICYmIHRoaXMubGFuZ3VhZ2UpIHRoaXMuc2V0UmVzb2x2ZWRMYW5ndWFnZSh0aGlzLmxhbmd1YWdlKTtcbiAgICAgICAgdXNlZENhbGxiYWNrKGUpO1xuICAgICAgfSk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHVzZWRDYWxsYmFjayhudWxsKTtcbiAgICB9XG4gIH1cblxuICByZWxvYWRSZXNvdXJjZXMobG5ncywgbnMsIGNhbGxiYWNrKSB7XG4gICAgY29uc3QgZGVmZXJyZWQgPSBkZWZlcigpO1xuICAgIGlmICh0eXBlb2YgbG5ncyA9PT0gJ2Z1bmN0aW9uJykge1xuICAgICAgY2FsbGJhY2sgPSBsbmdzO1xuICAgICAgbG5ncyA9IHVuZGVmaW5lZDtcbiAgICB9XG4gICAgaWYgKHR5cGVvZiBucyA9PT0gJ2Z1bmN0aW9uJykge1xuICAgICAgY2FsbGJhY2sgPSBucztcbiAgICAgIG5zID0gdW5kZWZpbmVkO1xuICAgIH1cbiAgICAvLyB3aXRob3V0IGxhbmd1YWdlczogdGhlIGN1cnJlbnQgb25lcyBhbmQgZXZlcnkgbGFuZ3VhZ2UgdGhlIGJhY2tlbmQgbG9hZGVkIG9yIHRyaWVkIHRvIGxvYWQgZm9yIHRoaXNcbiAgICAvLyBpbnN0YW5jZSBhbmQgaXRzIGNsb25lcyAodGhleSBzaGFyZSB0aGUgY29ubmVjdG9yKSwgc28gYSBwZXJpb2RpYyByZWxvYWQgb2YgYSBiYWNrZW5kIGFsc28gY292ZXJzIHRoZVxuICAgIC8vIGxhbmd1YWdlcyBhIGNsb25lIGxvYWRlZCBvbiBkZW1hbmRcbiAgICBpZiAoIWxuZ3MpIHtcbiAgICAgIGNvbnN0IHJlcXVlc3RlZCA9IE9iamVjdC5rZXlzKHRoaXMuc2VydmljZXMuYmFja2VuZENvbm5lY3Rvci5zdGF0ZSkubWFwKChuYW1lKSA9PiBuYW1lLnNwbGl0KCd8JylbMF0pO1xuICAgICAgbG5ncyA9IFsuLi5uZXcgU2V0KFsuLi4odGhpcy5sYW5ndWFnZXMgfHwgW10pLCAuLi5yZXF1ZXN0ZWRdKV0uZmlsdGVyKChsKSA9PiBsICE9PSAnY2ltb2RlJyk7XG4gICAgfSBlbHNlIGlmIChpc1N0cmluZyhsbmdzKSkge1xuICAgICAgLy8gYSBjb2RlIHBhc3NlZCBpbiBnb2VzIHRvIHRoZSBiYWNrZW5kIGFzIGl0IGlzOiByZWZ1c2VkIGFzIGluIGxvYWRMYW5ndWFnZXMoKVxuICAgICAgaWYgKGlzUmVmdXNlZExhbmd1YWdlQ29kZSh0aGlzLCBsbmdzKSkgbG5ncyA9IFtdO1xuICAgIH0gZWxzZSB7XG4gICAgICBsbmdzID0gbG5ncy5maWx0ZXIoKGwpID0+ICFpc1JlZnVzZWRMYW5ndWFnZUNvZGUodGhpcywgbCkpO1xuICAgIH1cbiAgICBpZiAoIW5zKSBucyA9IHRoaXMub3B0aW9ucy5ucztcbiAgICBpZiAoIWNhbGxiYWNrKSBjYWxsYmFjayA9IG5vb3A7XG4gICAgdGhpcy5zZXJ2aWNlcy5iYWNrZW5kQ29ubmVjdG9yLnJlbG9hZChsbmdzLCBucywgZXJyID0+IHtcbiAgICAgIGRlZmVycmVkLnJlc29sdmUoKTsgLy8gbm90IHJlamVjdGluZyBvbiBlcnIgKGFzIGVyciBpcyBvbmx5IGEgbG9hZGluZyB0cmFuc2xhdGlvbiBmYWlsZWQgd2FybmluZylcbiAgICAgIGNhbGxiYWNrKGVycik7XG4gICAgfSk7XG4gICAgcmV0dXJuIGRlZmVycmVkO1xuICB9XG5cbiAgdXNlKG1vZHVsZSkge1xuICAgIGlmICghbW9kdWxlKSB0aHJvdyBuZXcgRXJyb3IoJ1lvdSBhcmUgcGFzc2luZyBhbiB1bmRlZmluZWQgbW9kdWxlISBQbGVhc2UgY2hlY2sgdGhlIG9iamVjdCB5b3UgYXJlIHBhc3NpbmcgdG8gaTE4bmV4dC51c2UoKScpXG4gICAgaWYgKCFtb2R1bGUudHlwZSkgdGhyb3cgbmV3IEVycm9yKCdZb3UgYXJlIHBhc3NpbmcgYSB3cm9uZyBtb2R1bGUhIFBsZWFzZSBjaGVjayB0aGUgb2JqZWN0IHlvdSBhcmUgcGFzc2luZyB0byBpMThuZXh0LnVzZSgpJylcblxuICAgIC8vIGEgc2Vjb25kIGJhY2tlbmQsIGRldGVjdG9yLCBpMThuRm9ybWF0IG9yIGZvcm1hdHRlciByZXBsYWNlcyB0aGUgZmlyc3Qgb25lXG4gICAgY29uc3Qgc2V0TW9kdWxlID0gKHR5cGUpID0+IHtcbiAgICAgIGlmICh0aGlzLm1vZHVsZXNbdHlwZV0gJiYgdGhpcy5tb2R1bGVzW3R5cGVdICE9PSBtb2R1bGUpIHtcbiAgICAgICAgY29uc3QgbXNnID0gYHVzZTogdGhpcyAke3R5cGV9IHJlcGxhY2VzIHRoZSAke3R5cGV9IHBhc3NlZCB0byBhbiBlYXJsaWVyIHVzZSgpIGNhbGw7IG9ubHkgb25lICR7dHlwZX0gaXMgdXNlZCBwZXIgaW5zdGFuY2VgO1xuICAgICAgICAvLyB1c2UoKSBtb3N0bHkgcnVucyBiZWZvcmUgaW5pdCgpIGhhcyBzZXQgdXAgdGhlIGxvZ2dlciAoYW5kIGRlYnVnKSwgc28gdGhlIHdhcm5pbmcgd2FpdHMgZm9yIGluaXQoKVxuICAgICAgICBpZiAodGhpcy5pc0luaXRpYWxpemluZyB8fCB0aGlzLmlzSW5pdGlhbGl6ZWQpIHRoaXMubG9nZ2VyLndhcm4obXNnKTtcbiAgICAgICAgZWxzZSAodGhpcy5wZW5kaW5nV2FybmluZ3MgPSB0aGlzLnBlbmRpbmdXYXJuaW5ncyB8fCBbXSkucHVzaChtc2cpO1xuICAgICAgfVxuICAgICAgdGhpcy5tb2R1bGVzW3R5cGVdID0gbW9kdWxlO1xuICAgIH07XG5cbiAgICBpZiAobW9kdWxlLnR5cGUgPT09ICdiYWNrZW5kJykge1xuICAgICAgc2V0TW9kdWxlKCdiYWNrZW5kJyk7XG4gICAgfVxuXG4gICAgaWYgKG1vZHVsZS50eXBlID09PSAnbG9nZ2VyJyB8fCAobW9kdWxlLmxvZyAmJiBtb2R1bGUud2FybiAmJiBtb2R1bGUuZXJyb3IpKSB7XG4gICAgICB0aGlzLm1vZHVsZXMubG9nZ2VyID0gbW9kdWxlO1xuICAgIH1cblxuICAgIGlmIChtb2R1bGUudHlwZSA9PT0gJ2xhbmd1YWdlRGV0ZWN0b3InKSB7XG4gICAgICBzZXRNb2R1bGUoJ2xhbmd1YWdlRGV0ZWN0b3InKTtcbiAgICB9XG5cbiAgICBpZiAobW9kdWxlLnR5cGUgPT09ICdpMThuRm9ybWF0Jykge1xuICAgICAgc2V0TW9kdWxlKCdpMThuRm9ybWF0Jyk7XG4gICAgfVxuXG4gICAgaWYgKG1vZHVsZS50eXBlID09PSAncG9zdFByb2Nlc3NvcicpIHtcbiAgICAgIHRoaXMuc2VydmljZXMucG9zdFByb2Nlc3NvcnNbbW9kdWxlLm5hbWVdID0gbW9kdWxlO1xuICAgIH1cblxuICAgIGlmIChtb2R1bGUudHlwZSA9PT0gJ2Zvcm1hdHRlcicpIHtcbiAgICAgIHNldE1vZHVsZSgnZm9ybWF0dGVyJyk7XG4gICAgfVxuXG4gICAgaWYgKG1vZHVsZS50eXBlID09PSAnM3JkUGFydHknKSB7XG4gICAgICB0aGlzLm1vZHVsZXMuZXh0ZXJuYWwucHVzaChtb2R1bGUpO1xuICAgIH1cblxuICAgIHJldHVybiB0aGlzO1xuICB9XG5cbiAgLy8gcHV0cyBzZXJ2ZXItcmVuZGVyZWQgcmVzb3VyY2VzIGludG8gdGhlIHN0b3JlIGFuZCBzd2l0Y2hlcyB0byB0aGUgc2VydmVyJ3MgbGFuZ3VhZ2UsIGVhY2ggb25jZVxuICAvLyAocmVhY3QtaTE4bmV4dCB1c2VTU1IsIG5leHQtaTE4bmV4dCkuIFNldHMgdGhlIHNhbWUgZmxhZ3MgdGhvc2Ugd3JvdGUgZGlyZWN0bHkgYmVmb3JlLlxuICBoeWRyYXRlKHJlc291cmNlcywgbG5nKSB7XG4gICAgLy8gYSBjbG9uZSBzaGFyZXMgaXRzIHBhcmVudCdzIHN0b3JlIChvbmUgY2xvbmUgcGVyIHJlcXVlc3Qgb24gYSBzZXJ2ZXIpOiBsaWtlIHVzZVNTUiwgbGVhdmUgaXQgYWxvbmVcbiAgICBpZiAodGhpcy5vcHRpb25zLmlzQ2xvbmUpIHJldHVybiB0aGlzO1xuICAgIGlmICghdGhpcy5zZXJ2aWNlcy5yZXNvdXJjZVN0b3JlKSB7XG4gICAgICB0aGlzLmxvZ2dlci53YXJuKCdoeWRyYXRlOiBjYWxsIGluaXQoKSBmaXJzdCwgdGhlIGluc3RhbmNlIGhhcyBubyByZXNvdXJjZSBzdG9yZSB5ZXQnKTtcbiAgICAgIHJldHVybiB0aGlzO1xuICAgIH1cbiAgICBpZiAocmVzb3VyY2VzICYmICF0aGlzLmluaXRpYWxpemVkU3RvcmVPbmNlKSB7XG4gICAgICB0aGlzLnNlcnZpY2VzLnJlc291cmNlU3RvcmUuZGF0YSA9IHJlc291cmNlcztcbiAgICAgIC8vIGFkZCB0aGUgbmFtZXNwYWNlcywgc28gYSBsYW5ndWFnZSBjaGFuZ2UgbG9hZHMgYWxsIG9mIHRoZW1cbiAgICAgIE9iamVjdC52YWx1ZXMocmVzb3VyY2VzKS5mb3JFYWNoKChsbmdSZXNvdXJjZXMpID0+IHtcbiAgICAgICAgT2JqZWN0LmtleXMobG5nUmVzb3VyY2VzKS5mb3JFYWNoKChucykgPT4ge1xuICAgICAgICAgIGlmICghdGhpcy5vcHRpb25zLm5zLmluY2x1ZGVzKG5zKSkgdGhpcy5vcHRpb25zLm5zLnB1c2gobnMpO1xuICAgICAgICB9KTtcbiAgICAgIH0pO1xuICAgICAgdGhpcy5pbml0aWFsaXplZFN0b3JlT25jZSA9IHRydWU7XG4gICAgICB0aGlzLmlzSW5pdGlhbGl6ZWQgPSB0cnVlO1xuICAgIH1cbiAgICBpZiAobG5nICYmICF0aGlzLmluaXRpYWxpemVkTGFuZ3VhZ2VPbmNlKSB7XG4gICAgICB0aGlzLmNoYW5nZUxhbmd1YWdlKGxuZyk7XG4gICAgICB0aGlzLmluaXRpYWxpemVkTGFuZ3VhZ2VPbmNlID0gdHJ1ZTtcbiAgICB9XG4gICAgcmV0dXJuIHRoaXM7XG4gIH1cblxuICBzZXRSZXNvbHZlZExhbmd1YWdlKGwpIHtcbiAgICBpZiAoIWwgfHwgIXRoaXMubGFuZ3VhZ2VzKSByZXR1cm47XG4gICAgaWYgKFsnY2ltb2RlJywgJ2RldiddLmluY2x1ZGVzKGwpKSByZXR1cm47XG4gICAgZm9yIChsZXQgbGkgPSAwOyBsaSA8IHRoaXMubGFuZ3VhZ2VzLmxlbmd0aDsgbGkrKykge1xuICAgICAgY29uc3QgbG5nSW5MbmdzID0gdGhpcy5sYW5ndWFnZXNbbGldO1xuICAgICAgaWYgKFsnY2ltb2RlJywgJ2RldiddLmluY2x1ZGVzKGxuZ0luTG5ncykpIGNvbnRpbnVlO1xuICAgICAgaWYgKHRoaXMuc3RvcmUuaGFzTGFuZ3VhZ2VTb21lVHJhbnNsYXRpb25zKGxuZ0luTG5ncykpIHtcbiAgICAgICAgdGhpcy5yZXNvbHZlZExhbmd1YWdlID0gbG5nSW5MbmdzO1xuICAgICAgICBicmVhaztcbiAgICAgIH1cbiAgICB9XG4gICAgaWYgKCF0aGlzLnJlc29sdmVkTGFuZ3VhZ2UgJiYgIXRoaXMubGFuZ3VhZ2VzLmluY2x1ZGVzKGwpICYmIHRoaXMuc3RvcmUuaGFzTGFuZ3VhZ2VTb21lVHJhbnNsYXRpb25zKGwpKSB7XG4gICAgICB0aGlzLnJlc29sdmVkTGFuZ3VhZ2UgPSBsO1xuICAgICAgdGhpcy5sYW5ndWFnZXMudW5zaGlmdChsKTtcbiAgICB9XG4gIH1cblxuICBjaGFuZ2VMYW5ndWFnZShsbmcsIGNhbGxiYWNrKSB7XG4gICAgdGhpcy5pc0xhbmd1YWdlQ2hhbmdpbmdUbyA9IGxuZztcbiAgICBjb25zdCBkZWZlcnJlZCA9IGRlZmVyKCk7XG4gICAgdGhpcy5lbWl0KCdsYW5ndWFnZUNoYW5naW5nJywgbG5nKTtcblxuICAgIGNvbnN0IHNldExuZ1Byb3BzID0gKGwpID0+IHtcbiAgICAgIHRoaXMubGFuZ3VhZ2UgPSBsO1xuICAgICAgdGhpcy5sYW5ndWFnZXMgPSB0aGlzLnNlcnZpY2VzLmxhbmd1YWdlVXRpbHMudG9SZXNvbHZlSGllcmFyY2h5KGwpO1xuICAgICAgLy8gZmluZCB0aGUgZmlyc3QgbGFuZ3VhZ2UgcmVzb2x2ZWQgbGFuZ3VhZ2VcbiAgICAgIHRoaXMucmVzb2x2ZWRMYW5ndWFnZSA9IHVuZGVmaW5lZDtcbiAgICAgIHRoaXMuc2V0UmVzb2x2ZWRMYW5ndWFnZShsKTtcbiAgICB9O1xuXG4gICAgY29uc3QgZG9uZSA9IChlcnIsIGwpID0+IHtcbiAgICAgIGlmIChsKSB7XG4gICAgICAgIGlmICh0aGlzLmlzTGFuZ3VhZ2VDaGFuZ2luZ1RvID09PSBsbmcpIHtcbiAgICAgICAgICBzZXRMbmdQcm9wcyhsKTtcbiAgICAgICAgICB0aGlzLnRyYW5zbGF0b3IuY2hhbmdlTGFuZ3VhZ2UobCk7XG4gICAgICAgICAgdGhpcy5pc0xhbmd1YWdlQ2hhbmdpbmdUbyA9IHVuZGVmaW5lZDtcbiAgICAgICAgICB0aGlzLmVtaXQoJ2xhbmd1YWdlQ2hhbmdlZCcsIGwpO1xuICAgICAgICAgIHRoaXMubG9nZ2VyLmxvZygnbGFuZ3VhZ2VDaGFuZ2VkJywgbCk7XG4gICAgICAgIH1cbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHRoaXMuaXNMYW5ndWFnZUNoYW5naW5nVG8gPSB1bmRlZmluZWQ7XG4gICAgICB9XG5cbiAgICAgIGRlZmVycmVkLnJlc29sdmUoKC4uLmFyZ3MpID0+IHRoaXMudCguLi5hcmdzKSk7XG4gICAgICBpZiAoY2FsbGJhY2spIGNhbGxiYWNrKGVyciwgKC4uLmFyZ3MpID0+IHRoaXMudCguLi5hcmdzKSk7XG4gICAgfTtcblxuICAgIGNvbnN0IHNldExuZyA9IGxuZ3MgPT4ge1xuICAgICAgLy8gaWYgZGV0ZWN0ZWQgbG5nIGlzIGZhbHN5LCBzZXQgaXQgdG8gZW1wdHkgYXJyYXksIHRvIG1ha2Ugc3VyZSBhdCBsZWFzdCB0aGUgZmFsbGJhY2tMbmcgd2lsbCBiZSB1c2VkXG4gICAgICBpZiAoIWxuZyAmJiAhbG5ncyAmJiB0aGlzLnNlcnZpY2VzLmxhbmd1YWdlRGV0ZWN0b3IpIGxuZ3MgPSBbXTtcbiAgICAgIC8vIGEgcmVmdXNlZCBjb2RlIGlzIHNraXBwZWQgbGlrZSBhbiB1bnN1cHBvcnRlZCBvbmU6IHRoZSBkZXRlY3RvcidzIG5leHQgY29kZSwgZWxzZSB0aGUgZmFsbGJhY2tcbiAgICAgIC8vIGxhbmd1YWdlLCBlbHNlIG5vbmUgKGZhbGxiYWNrTG5nOiBmYWxzZSBsZWF2ZXMgdGhlIGxhbmd1YWdlIHVuc2V0KS4gV2l0aCBzdXBwb3J0ZWRMbmdzIHRoZSBpbnB1dCBpc1xuICAgICAgLy8gbWF0Y2hlZCBhcyBiZWZvcmUgKCdkZS1ERTtxPTAuOScgZ2l2ZXMgJ2RlJyk7IG9ubHkgYW4gdW5zYWZlIG1hdGNoIGlzIHJlZnVzZWQsIHdoaWNoIG9ubHlcbiAgICAgIC8vIG5vbkV4cGxpY2l0U3VwcG9ydGVkTG5ncyBjYW4gcmV0dXJuICgnZGUtPHg+JyBmb3IgYSBzdXBwb3J0ZWQgJ2RlJylcbiAgICAgIGNvbnN0IHsgc3VwcG9ydGVkTG5ncyB9ID0gdGhpcy5vcHRpb25zO1xuICAgICAgaWYgKGxuZ3MgJiYgIXN1cHBvcnRlZExuZ3MpIHtcbiAgICAgICAgY29uc3QgYWNjZXB0ZWQgPSBbXS5jb25jYXQobG5ncykuZmlsdGVyKChjKSA9PiAhaXNSZWZ1c2VkTGFuZ3VhZ2VDb2RlKHRoaXMsIGMpKTtcbiAgICAgICAgaWYgKGFjY2VwdGVkLmxlbmd0aCA8IFtdLmNvbmNhdChsbmdzKS5sZW5ndGgpIGxuZ3MgPSBhY2NlcHRlZDtcbiAgICAgIH1cbiAgICAgIC8vIGRlcGVuZGluZyBvbiBBUEkgaW4gZGV0ZWN0b3IgbG5nIGNhbiBiZSBhIHN0cmluZyAob2xkKSBvciBhbiBhcnJheSBvZiBsYW5ndWFnZXMgb3JkZXJlZCBpbiBwcmlvcml0eVxuICAgICAgY29uc3QgZmwgPSBpc1N0cmluZyhsbmdzKSA/IGxuZ3MgOiBsbmdzICYmIGxuZ3NbMF07XG4gICAgICBsZXQgbCA9IHRoaXMuc3RvcmUuaGFzTGFuZ3VhZ2VTb21lVHJhbnNsYXRpb25zKGZsKSA/IGZsIDogdGhpcy5zZXJ2aWNlcy5sYW5ndWFnZVV0aWxzLmdldEJlc3RNYXRjaEZyb21Db2Rlcyhpc1N0cmluZyhsbmdzKSA/IFtsbmdzXSA6IGxuZ3MpO1xuICAgICAgaWYgKHN1cHBvcnRlZExuZ3MgJiYgaXNSZWZ1c2VkTGFuZ3VhZ2VDb2RlKHRoaXMsIGwpKSBsID0gdGhpcy5zZXJ2aWNlcy5sYW5ndWFnZVV0aWxzLmdldEJlc3RNYXRjaEZyb21Db2RlcyhbXSk7XG5cbiAgICAgIGlmIChsKSB7XG4gICAgICAgIGlmICghdGhpcy5sYW5ndWFnZSkge1xuICAgICAgICAgIHNldExuZ1Byb3BzKGwpO1xuICAgICAgICB9XG4gICAgICAgIGlmICghdGhpcy50cmFuc2xhdG9yLmxhbmd1YWdlKSB0aGlzLnRyYW5zbGF0b3IuY2hhbmdlTGFuZ3VhZ2UobCk7XG5cbiAgICAgICAgdGhpcy5zZXJ2aWNlcy5sYW5ndWFnZURldGVjdG9yPy5jYWNoZVVzZXJMYW5ndWFnZT8uKGwpO1xuICAgICAgfVxuXG4gICAgICB0aGlzLmxvYWRSZXNvdXJjZXMobCwgZXJyID0+IHtcbiAgICAgICAgZG9uZShlcnIsIGwpO1xuICAgICAgfSk7XG4gICAgfTtcblxuICAgIGlmICghbG5nICYmIHRoaXMuc2VydmljZXMubGFuZ3VhZ2VEZXRlY3RvciAmJiAhdGhpcy5zZXJ2aWNlcy5sYW5ndWFnZURldGVjdG9yLmFzeW5jKSB7XG4gICAgICBzZXRMbmcodGhpcy5zZXJ2aWNlcy5sYW5ndWFnZURldGVjdG9yLmRldGVjdCgpKTtcbiAgICB9IGVsc2UgaWYgKCFsbmcgJiYgdGhpcy5zZXJ2aWNlcy5sYW5ndWFnZURldGVjdG9yICYmIHRoaXMuc2VydmljZXMubGFuZ3VhZ2VEZXRlY3Rvci5hc3luYykge1xuICAgICAgY29uc3QgY2FsbGJhY2tBcGkgPSBjYWxsYmFja0FwaU9mKHRoaXMuc2VydmljZXMubGFuZ3VhZ2VEZXRlY3Rvcik7XG4gICAgICBpZiAoY2FsbGJhY2tBcGkgPT09IGZhbHNlIHx8IChjYWxsYmFja0FwaSA9PT0gdW5kZWZpbmVkICYmIHRoaXMuc2VydmljZXMubGFuZ3VhZ2VEZXRlY3Rvci5kZXRlY3QubGVuZ3RoID09PSAwKSkge1xuICAgICAgICB0aGlzLnNlcnZpY2VzLmxhbmd1YWdlRGV0ZWN0b3IuZGV0ZWN0KCkudGhlbihzZXRMbmcpO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdGhpcy5zZXJ2aWNlcy5sYW5ndWFnZURldGVjdG9yLmRldGVjdChzZXRMbmcpO1xuICAgICAgfVxuICAgIH0gZWxzZSB7XG4gICAgICBzZXRMbmcobG5nKTtcbiAgICB9XG5cbiAgICByZXR1cm4gZGVmZXJyZWQ7XG4gIH1cblxuICAvLyBgZml4ZWRPcHRzYCAob3B0aW9uYWwgNHRoIGFyZykgY2FycmllcyBvcHRpb25zIHRoYXQgYXJlIHRpZWQgdG8gdGhlXG4gIC8vIGJvdW5kIHQgZnVuY3Rpb24gcmF0aGVyIHRoYW4gdG8gdGhlIHJlc29sdXRpb24gb2YgYW55IHNpbmdsZSBjYWxsOlxuICAvL1xuICAvLyAgIC0gYHNjb3BlTnM/OiBzdHJpbmdbXWBcbiAgLy8gICAgICAgRnVsbCBuYW1lc3BhY2UgbGlzdCB0aGUgYm91bmQgdCB3YXMgY3JlYXRlZCBmb3IgKGUuZy4gdGhlIGFycmF5XG4gIC8vICAgICAgIHBhc3NlZCB0byBgdXNlVHJhbnNsYXRpb24oWyduc0EnLCduc0InXSlgKS4gVXNlZCAqb25seSogYnkgdGhlXG4gIC8vICAgICAgIHNlbGVjdG9yIHBhdGggdG8gZGVjaWRlIHdoZXRoZXIgYHBhdGhbMF1gIHNob3VsZCBiZSByZXdyaXR0ZW4gYXNcbiAgLy8gICAgICAgYSBuYW1lc3BhY2UgcHJlZml4LiBSZXNvbHV0aW9uIHNlbWFudGljcyBhcmUgdW5jaGFuZ2VkOiB0aGUgYm91bmRcbiAgLy8gICAgICAgYG5zYCAoYSBzaW5nbGUgcHJpbWFyeSBzdHJpbmcpIHN0aWxsIGRyaXZlcyBgVHJhbnNsYXRvci50cmFuc2xhdGVgLlxuICAvLyAgICAgICBUaGlzIGRlY291cGxlcyBzZWxlY3RvciBucy1kZXRlY3Rpb24gZnJvbSByZXNvbHV0aW9uIHNjb3BlIHNvIGFcbiAgLy8gICAgICAgcmVhY3QtaTE4bmV4dCBob29rIGNhbGxlZCB3aXRoIG11bHRpcGxlIG5hbWVzcGFjZXMgY2FuIHJvdXRlXG4gIC8vICAgICAgIGB0KCQgPT4gJC5zZWNvbmRhcnkuZm9vKWAgY29ycmVjdGx5ICp3aXRob3V0KiB0dXJuaW5nIGV2ZXJ5XG4gIC8vICAgICAgIGB0KCdmb28nKWAgbG9va3VwIGludG8gYSBtdWx0aS1ucyBmYWxsYmFjayBjaGFpbi5cbiAgLy8gICAgICAgU2VlIHRoZSB2MjUuOC4xOSBzZWxlY3RvciBydWxlIGluIGBzcmMvc2VsZWN0b3IuanNgLlxuICBnZXRGaXhlZFQobG5nLCBucywga2V5UHJlZml4LCBmaXhlZE9wdHMpIHtcbiAgICBjb25zdCBzY29wZU5zID0gZml4ZWRPcHRzPy5zY29wZU5zO1xuICAgIGNvbnN0IGZpeGVkVCA9IChrZXksIG9wdHMsIC4uLnJlc3QpID0+IHtcbiAgICAgIGxldCBvO1xuICAgICAgaWYgKHR5cGVvZiBvcHRzICE9PSAnb2JqZWN0Jykge1xuICAgICAgICBvID0gdGhpcy5vcHRpb25zLm92ZXJsb2FkVHJhbnNsYXRpb25PcHRpb25IYW5kbGVyKFtrZXksIG9wdHNdLmNvbmNhdChyZXN0KSk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBvID0geyAuLi5vcHRzIH07XG4gICAgICB9XG5cbiAgICAgIG8ubG5nID0gby5sbmcgfHwgZml4ZWRULmxuZztcbiAgICAgIG8ubG5ncyA9IG8ubG5ncyB8fCBmaXhlZFQubG5ncztcbiAgICAgIC8vIERldGVjdCBwZXItY2FsbCBleHBsaWNpdCBgbnNgIEJFRk9SRSBhdXRvLWZpbGxpbmcgZnJvbSBmaXhlZFQubnMsIHNvIHRoZVxuICAgICAgLy8gc2VsZWN0b3IgY2FuIHByZWZlciBjYWxsLWxldmVsIG5zIG92ZXIgdGhlIGJvdW5kIHNjb3BlTnMuXG4gICAgICBjb25zdCBleHBsaWNpdENhbGxOcyA9IG8ubnMgIT09IHVuZGVmaW5lZCAmJiBvLm5zICE9PSBudWxsO1xuICAgICAgby5ucyA9IG8ubnMgfHwgZml4ZWRULm5zO1xuICAgICAgaWYgKG8ua2V5UHJlZml4ICE9PSAnJykgby5rZXlQcmVmaXggPSBvLmtleVByZWZpeCB8fCBrZXlQcmVmaXggfHwgZml4ZWRULmtleVByZWZpeDtcblxuICAgICAgLy8ga2V5c0Zyb21TZWxlY3RvciBtdXN0IGJlIGNhbGxlZCBhZnRlciBvLm5zIGlzIHJlc29sdmVkIGFib3ZlLCBzbyB0aGF0IG5hbWVzcGFjZVxuICAgICAgLy8gcmV3cml0aW5nIHVzZXMgdGhlIGVmZmVjdGl2ZSBuYW1lc3BhY2UgKGUuZy4gdGhlIG9uZSBmaXhlZCBieSBnZXRGaXhlZFQpIHJhdGhlclxuICAgICAgLy8gdGhhbiB0aGUgcmF3IGdsb2JhbCBucyBhcnJheSBmcm9tIHRoaXMub3B0aW9ucy4gUHJlY2VkZW5jZSBmb3Igc2VsZWN0b3JcbiAgICAgIC8vIG5zLWRldGVjdGlvbiAoaGlnaGVzdCBmaXJzdCk6XG4gICAgICAvLyAgIDEuIGBvLm5zYCBpZiB0aGUgY2FsbGVyIHBhc3NlZCBpdCBleHBsaWNpdGx5IG9uIHRoaXMgY2FsbFxuICAgICAgLy8gICAyLiBgc2NvcGVOc2AgaWYgdGhlIGJvdW5kIHQgY2FycmllcyBpdCAodGhlIGhvb2sncyBmdWxsIG5zIGxpc3QpXG4gICAgICAvLyAgIDMuIGBvLm5zYCBwb3B1bGF0ZWQgZnJvbSBmaXhlZFQubnMgLyB0aGlzLm9wdGlvbnNcbiAgICAgIC8vIFRoaXMgZGVjb3VwbGVzIHNlbGVjdG9yIHBhdGhbMF0gbWF0Y2hpbmcgZnJvbSByZXNvbHV0aW9uIHNjb3BlLiBgby5uc2BcbiAgICAgIC8vIGNvbnRpbnVlcyB0byBkcml2ZSBgVHJhbnNsYXRvci50cmFuc2xhdGVgIHJlc29sdXRpb24gdW5jaGFuZ2VkLlxuICAgICAgY29uc3Qgc2VsZWN0b3JPcHRzID0geyAuLi50aGlzLm9wdGlvbnMsIC4uLm8gfTtcbiAgICAgIGlmIChBcnJheS5pc0FycmF5KHNjb3BlTnMpICYmICFleHBsaWNpdENhbGxOcykgc2VsZWN0b3JPcHRzLm5zID0gc2NvcGVOcztcbiAgICAgIGlmICh0eXBlb2Ygby5rZXlQcmVmaXggPT09ICdmdW5jdGlvbicpIG8ua2V5UHJlZml4ID0ga2V5c0Zyb21TZWxlY3RvcihvLmtleVByZWZpeCwgc2VsZWN0b3JPcHRzKTtcbiAgICAgIGNvbnN0IGtleVNlcGFyYXRvciA9IHRoaXMub3B0aW9ucy5rZXlTZXBhcmF0b3IgfHwgJy4nO1xuICAgICAgbGV0IHJlc3VsdEtleVxuICAgICAgaWYgKG8ua2V5UHJlZml4ICYmIEFycmF5LmlzQXJyYXkoa2V5KSkge1xuICAgICAgICByZXN1bHRLZXkgPSBrZXkubWFwKGsgPT4ge1xuICAgICAgICAgIGlmICh0eXBlb2YgayA9PT0gJ2Z1bmN0aW9uJykgayA9IGtleXNGcm9tU2VsZWN0b3Ioaywgc2VsZWN0b3JPcHRzKTtcbiAgICAgICAgICByZXR1cm4gYCR7by5rZXlQcmVmaXh9JHtrZXlTZXBhcmF0b3J9JHtrfWBcbiAgICAgICAgfSk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBpZiAodHlwZW9mIGtleSA9PT0gJ2Z1bmN0aW9uJykga2V5ID0ga2V5c0Zyb21TZWxlY3RvcihrZXksIHNlbGVjdG9yT3B0cyk7XG4gICAgICAgIHJlc3VsdEtleSA9IG8ua2V5UHJlZml4ID8gYCR7by5rZXlQcmVmaXh9JHtrZXlTZXBhcmF0b3J9JHtrZXl9YCA6IGtleTtcbiAgICAgIH1cbiAgICAgIHJldHVybiB0aGlzLnQocmVzdWx0S2V5LCBvKTtcbiAgICB9O1xuICAgIGlmIChpc1N0cmluZyhsbmcpKSB7XG4gICAgICBmaXhlZFQubG5nID0gbG5nO1xuICAgIH0gZWxzZSB7XG4gICAgICBmaXhlZFQubG5ncyA9IGxuZztcbiAgICB9XG4gICAgZml4ZWRULm5zID0gbnM7XG4gICAgZml4ZWRULmtleVByZWZpeCA9IGtleVByZWZpeDtcbiAgICByZXR1cm4gZml4ZWRUO1xuICB9XG5cbiAgdCguLi5hcmdzKSB7XG4gICAgaWYgKCF0aGlzLnRyYW5zbGF0b3IpIHtcbiAgICAgIHRoaXMubG9nZ2VyLndhcm4oJ3Q6IGNhbGxlZCBiZWZvcmUgaW5pdCgpOyByZXR1cm5pbmcgYW4gZW1wdHkgc3RyaW5nJyk7XG4gICAgICByZXR1cm4gJyc7XG4gICAgfVxuICAgIHJldHVybiB0aGlzLnRyYW5zbGF0b3IudHJhbnNsYXRlKC4uLmFyZ3MpO1xuICB9XG5cbiAgZXhpc3RzKC4uLmFyZ3MpIHtcbiAgICByZXR1cm4gdGhpcy50cmFuc2xhdG9yPy5leGlzdHMoLi4uYXJncyk7XG4gIH1cblxuICBzZXREZWZhdWx0TmFtZXNwYWNlKG5zKSB7XG4gICAgdGhpcy5vcHRpb25zLmRlZmF1bHROUyA9IG5zO1xuICAgIC8vIGEgY2xvbmUncyB0cmFuc2xhdG9yIGhhcyBpdHMgb3duIG9wdGlvbnMgb2JqZWN0IChzZWUgY2xvbmVJbnN0YW5jZSlcbiAgICBpZiAodGhpcy50cmFuc2xhdG9yPy5vcHRpb25zKSB0aGlzLnRyYW5zbGF0b3Iub3B0aW9ucy5kZWZhdWx0TlMgPSBucztcbiAgfVxuXG4gIGhhc0xvYWRlZE5hbWVzcGFjZShucywgb3B0aW9ucyA9IHt9KSB7XG4gICAgaWYgKCF0aGlzLmlzSW5pdGlhbGl6ZWQpIHtcbiAgICAgIHRoaXMubG9nZ2VyLndhcm4oJ2hhc0xvYWRlZE5hbWVzcGFjZTogaTE4bmV4dCB3YXMgbm90IGluaXRpYWxpemVkJywgdGhpcy5sYW5ndWFnZXMpO1xuICAgICAgcmV0dXJuIGZhbHNlO1xuICAgIH1cbiAgICBpZiAoIXRoaXMubGFuZ3VhZ2VzIHx8ICF0aGlzLmxhbmd1YWdlcy5sZW5ndGgpIHtcbiAgICAgIHRoaXMubG9nZ2VyLndhcm4oJ2hhc0xvYWRlZE5hbWVzcGFjZTogaTE4bi5sYW5ndWFnZXMgd2VyZSB1bmRlZmluZWQgb3IgZW1wdHknLCB0aGlzLmxhbmd1YWdlcyk7XG4gICAgICByZXR1cm4gZmFsc2U7XG4gICAgfVxuXG4gICAgY29uc3QgbG5nID0gb3B0aW9ucy5sbmcgfHwgdGhpcy5yZXNvbHZlZExhbmd1YWdlIHx8IHRoaXMubGFuZ3VhZ2VzWzBdO1xuICAgIGNvbnN0IGZhbGxiYWNrTG5nID0gdGhpcy5vcHRpb25zID8gdGhpcy5vcHRpb25zLmZhbGxiYWNrTG5nIDogZmFsc2U7XG4gICAgY29uc3QgbGFzdExuZyA9IHRoaXMubGFuZ3VhZ2VzW3RoaXMubGFuZ3VhZ2VzLmxlbmd0aCAtIDFdO1xuXG4gICAgLy8gd2UncmUgaW4gY2ltb2RlIHNvIHRoaXMgc2hhbGwgcGFzc1xuICAgIGlmIChsbmcudG9Mb3dlckNhc2UoKSA9PT0gJ2NpbW9kZScpIHJldHVybiB0cnVlO1xuXG4gICAgY29uc3QgbG9hZE5vdFBlbmRpbmcgPSAobCwgbikgPT4ge1xuICAgICAgY29uc3QgbG9hZFN0YXRlID0gdGhpcy5zZXJ2aWNlcy5iYWNrZW5kQ29ubmVjdG9yLnN0YXRlW2Ake2x9fCR7bn1gXTtcbiAgICAgIHJldHVybiBsb2FkU3RhdGUgPT09IC0xIHx8IGxvYWRTdGF0ZSA9PT0gMCB8fCBsb2FkU3RhdGUgPT09IDI7XG4gICAgfTtcblxuICAgIC8vIG9wdGlvbmFsIGluamVjdGVkIGNoZWNrXG4gICAgaWYgKG9wdGlvbnMucHJlY2hlY2spIHtcbiAgICAgIGNvbnN0IHByZVJlc3VsdCA9IG9wdGlvbnMucHJlY2hlY2sodGhpcywgbG9hZE5vdFBlbmRpbmcpO1xuICAgICAgaWYgKHByZVJlc3VsdCAhPT0gdW5kZWZpbmVkKSByZXR1cm4gcHJlUmVzdWx0O1xuICAgIH1cblxuICAgIC8vIGxvYWRlZCAtPiBTVUNDRVNTXG4gICAgaWYgKHRoaXMuaGFzUmVzb3VyY2VCdW5kbGUobG5nLCBucykpIHJldHVybiB0cnVlO1xuXG4gICAgLy8gd2VyZSBub3QgbG9hZGluZyBhdCBhbGwgLT4gU0VNSSBTVUNDRVNTXG4gICAgaWYgKCF0aGlzLnNlcnZpY2VzLmJhY2tlbmRDb25uZWN0b3IuYmFja2VuZCB8fCAodGhpcy5vcHRpb25zLnJlc291cmNlcyAmJiAhdGhpcy5vcHRpb25zLnBhcnRpYWxCdW5kbGVkTGFuZ3VhZ2VzKSkgcmV0dXJuIHRydWU7XG5cbiAgICAvLyBhIHBhc3NlZCBpbiBsbmcgaXMgYSByYXcgY29kZTogbG9hZExhbmd1YWdlcygpIHN0b3JlcyBpdCB1bmRlciBpdHMgcmVzb2x2ZWQgY29kZSAoZm9ybWF0dGVkLCByZWR1Y2VkXG4gICAgLy8gcGVyIGBsb2FkYCksIG9yIHNraXBzIGl0IGVudGlyZWx5IG91dHNpZGUgc3VwcG9ydGVkTG5ncyAtIGNoZWNraW5nIHRoZSByYXcgY29kZSB3b3VsZCB3YWl0IGZvcmV2ZXJcbiAgICBjb25zdCB7IGxhbmd1YWdlVXRpbHMgfSA9IHRoaXMuc2VydmljZXM7XG4gICAgY29uc3QgbG9hZExuZyA9ICFvcHRpb25zLmxuZyA/IGxuZyA6IGxhbmd1YWdlVXRpbHMuaXNTdXBwb3J0ZWRDb2RlKGxuZykgJiYgbGFuZ3VhZ2VVdGlscy50b1Jlc29sdmVIaWVyYXJjaHkobG5nLCBmYWxzZSlbMF07XG5cbiAgICAvLyBmYWlsZWQgbG9hZGluZyBucyAtIGJ1dCBhdCBsZWFzdCBmYWxsYmFjayBpcyBub3QgcGVuZGluZyAtPiBTRU1JIFNVQ0NFU1NcbiAgICBpZiAoKCFsb2FkTG5nIHx8IGxvYWROb3RQZW5kaW5nKGxvYWRMbmcsIG5zKSkgJiYgKCFmYWxsYmFja0xuZyB8fCBsb2FkTm90UGVuZGluZyhsYXN0TG5nLCBucykpKSByZXR1cm4gdHJ1ZTtcblxuICAgIHJldHVybiBmYWxzZTtcbiAgfVxuXG4gIGxvYWROYW1lc3BhY2VzKG5zLCBjYWxsYmFjaykge1xuICAgIGNvbnN0IGRlZmVycmVkID0gZGVmZXIoKTtcblxuICAgIC8vIGJlZm9yZSBpbml0KCkgKHJlYWN0LWkxOG5leHQncyB1c2VUcmFuc2xhdGlvbiBjYW4gY2FsbCBpdCB0aGVuKTogbm90aGluZyB0byBsb2FkIHlldCwgYXMgaW4gdjI2LFxuICAgIC8vIHdoZXJlIHRoZSBvcHRpb25zIG9mIGFuIGluc3RhbmNlIHdlcmUgZW1wdHkgdW50aWwgaW5pdCgpXG4gICAgaWYgKCF0aGlzLm9wdGlvbnMubnMgfHwgIXRoaXMuc2VydmljZXMuYmFja2VuZENvbm5lY3Rvcikge1xuICAgICAgaWYgKGNhbGxiYWNrKSBjYWxsYmFjaygpO1xuICAgICAgcmV0dXJuIFByb21pc2UucmVzb2x2ZSgpO1xuICAgIH1cbiAgICBpZiAoaXNTdHJpbmcobnMpKSBucyA9IFtuc107XG5cbiAgICBucy5mb3JFYWNoKG4gPT4ge1xuICAgICAgaWYgKCF0aGlzLm9wdGlvbnMubnMuaW5jbHVkZXMobikpIHRoaXMub3B0aW9ucy5ucy5wdXNoKG4pO1xuICAgIH0pO1xuXG4gICAgdGhpcy5sb2FkUmVzb3VyY2VzKGVyciA9PiB7XG4gICAgICBkZWZlcnJlZC5yZXNvbHZlKCk7XG4gICAgICBpZiAoY2FsbGJhY2spIGNhbGxiYWNrKGVycik7XG4gICAgfSk7XG5cbiAgICByZXR1cm4gZGVmZXJyZWQ7XG4gIH1cblxuICBsb2FkTGFuZ3VhZ2VzKGxuZ3MsIGNhbGxiYWNrKSB7XG4gICAgY29uc3QgZGVmZXJyZWQgPSBkZWZlcigpO1xuXG4gICAgaWYgKGlzU3RyaW5nKGxuZ3MpKSBsbmdzID0gW2xuZ3NdO1xuICAgIGNvbnN0IHByZWxvYWRlZCA9IHRoaXMub3B0aW9ucy5wcmVsb2FkIHx8IFtdO1xuXG4gICAgY29uc3QgbmV3TG5ncyA9IGxuZ3MuZmlsdGVyKGxuZyA9PiAhcHJlbG9hZGVkLmluY2x1ZGVzKGxuZykgJiYgIWlzUmVmdXNlZExhbmd1YWdlQ29kZSh0aGlzLCBsbmcpICYmIHRoaXMuc2VydmljZXMubGFuZ3VhZ2VVdGlscy5pc1N1cHBvcnRlZENvZGUobG5nKSk7XG4gICAgLy8gRXhpdCBlYXJseSBpZiBhbGwgZ2l2ZW4gbGFuZ3VhZ2VzIGFyZSBhbHJlYWR5IHByZWxvYWRlZFxuICAgIGlmICghbmV3TG5ncy5sZW5ndGgpIHtcbiAgICAgIGlmIChjYWxsYmFjaykgY2FsbGJhY2soKTtcbiAgICAgIHJldHVybiBQcm9taXNlLnJlc29sdmUoKTtcbiAgICB9XG5cbiAgICB0aGlzLm9wdGlvbnMucHJlbG9hZCA9IGtlZXBSZWNlbnRBZGRlZExhbmd1YWdlcyh0aGlzLCBwcmVsb2FkZWQuY29uY2F0KG5ld0xuZ3MpKTtcbiAgICBjb25zdCBkb25lID0gKGVycikgPT4ge1xuICAgICAgZGVmZXJyZWQucmVzb2x2ZSgpO1xuICAgICAgaWYgKGNhbGxiYWNrKSBjYWxsYmFjayhlcnIpO1xuICAgIH07XG4gICAgaWYgKHRoaXMub3B0aW9ucy5yZXNvdXJjZXMgJiYgIXRoaXMub3B0aW9ucy5wYXJ0aWFsQnVuZGxlZExhbmd1YWdlcykge1xuICAgICAgZG9uZShudWxsKTtcbiAgICAgIHJldHVybiBkZWZlcnJlZDtcbiAgICB9XG4gICAgLy8gb25seSB0aGUgYWRkZWQgbGFuZ3VhZ2VzICh3aXRoIHRoZWlyIGZhbGxiYWNrcykgYXJlIHJlYWQsIG5vdCBhbGwgb2YgcHJlbG9hZCBhZ2FpbjogYSBmYWlsZWQgcmVhZCB0aGVcbiAgICAvLyBCYWNrZW5kQ29ubmVjdG9yIG5vIGxvbmdlciByZW1lbWJlcnMgKGl0IGtlZXBzIHRoZSBtb3N0IHJlY2VudCAxMDAwKSB3b3VsZCBiZSByZWFkIGFnYWluIG9uIGV2ZXJ5IGNhbGxcbiAgICBjb25zdCB0b0xvYWQgPSBbXTtcbiAgICBuZXdMbmdzLmZvckVhY2goKGxuZykgPT4gYXBwZW5kSGllcmFyY2h5KHRoaXMsIHRvTG9hZCwgbG5nKSk7XG4gICAgdGhpcy5zZXJ2aWNlcy5iYWNrZW5kQ29ubmVjdG9yLmxvYWQodG9Mb2FkLCB0aGlzLm9wdGlvbnMubnMsIChlcnIpID0+IHtcbiAgICAgIC8vIGFzIGluIGxvYWRSZXNvdXJjZXMoKTogYSBsYW5ndWFnZSB3aG9zZSBmaXJzdCByZWFkIGZhaWxlZCBnZXRzIGl0cyByZXNvbHZlZCBsYW5ndWFnZSBoZXJlXG4gICAgICBpZiAoIWVyciAmJiAhdGhpcy5yZXNvbHZlZExhbmd1YWdlICYmIHRoaXMubGFuZ3VhZ2UpIHRoaXMuc2V0UmVzb2x2ZWRMYW5ndWFnZSh0aGlzLmxhbmd1YWdlKTtcbiAgICAgIGRvbmUoZXJyKTtcbiAgICB9KTtcblxuICAgIHJldHVybiBkZWZlcnJlZDtcbiAgfVxuXG4gIGRpcihsbmcpIHtcbiAgICBpZiAoIWxuZykgbG5nID0gdGhpcy5yZXNvbHZlZExhbmd1YWdlIHx8ICh0aGlzLmxhbmd1YWdlcz8ubGVuZ3RoID4gMCA/IHRoaXMubGFuZ3VhZ2VzWzBdIDogdGhpcy5sYW5ndWFnZSk7XG4gICAgaWYgKCFsbmcpIHJldHVybiAnbHRyJztcblxuICAgIHRyeSB7XG4gICAgICBjb25zdCBsID0gbmV3IEludGwuTG9jYWxlKGxuZylcbiAgICAgIGlmIChsICYmIGwuZ2V0VGV4dEluZm8pIHtcbiAgICAgICAgY29uc3QgdGkgPSBsLmdldFRleHRJbmZvKClcbiAgICAgICAgaWYgKHRpICYmIHRpLmRpcmVjdGlvbikgcmV0dXJuIHRpLmRpcmVjdGlvblxuICAgICAgfVxuICAgIH0gY2F0Y2ggKGUpIHsvKiBmYWxsIHRocm91Z2ggKi99XG5cbiAgICBjb25zdCBydGxMbmdzID0gW1xuICAgICAgJ2FyJyxcbiAgICAgICdzaHUnLFxuICAgICAgJ3NxcicsXG4gICAgICAnc3NoJyxcbiAgICAgICd4YWEnLFxuICAgICAgJ3loZCcsXG4gICAgICAneXVkJyxcbiAgICAgICdhYW8nLFxuICAgICAgJ2FiaCcsXG4gICAgICAnYWJ2JyxcbiAgICAgICdhY20nLFxuICAgICAgJ2FjcScsXG4gICAgICAnYWN3JyxcbiAgICAgICdhY3gnLFxuICAgICAgJ2FjeScsXG4gICAgICAnYWRmJyxcbiAgICAgICdhZHMnLFxuICAgICAgJ2FlYicsXG4gICAgICAnYWVjJyxcbiAgICAgICdhZmInLFxuICAgICAgJ2FqcCcsXG4gICAgICAnYXBjJyxcbiAgICAgICdhcGQnLFxuICAgICAgJ2FyYicsXG4gICAgICAnYXJxJyxcbiAgICAgICdhcnMnLFxuICAgICAgJ2FyeScsXG4gICAgICAnYXJ6JyxcbiAgICAgICdhdXonLFxuICAgICAgJ2F2bCcsXG4gICAgICAnYXloJyxcbiAgICAgICdheWwnLFxuICAgICAgJ2F5bicsXG4gICAgICAnYXlwJyxcbiAgICAgICdiYnonLFxuICAgICAgJ3BnYScsXG4gICAgICAnaGUnLFxuICAgICAgJ2l3JyxcbiAgICAgICdwcycsXG4gICAgICAncGJ0JyxcbiAgICAgICdwYnUnLFxuICAgICAgJ3BzdCcsXG4gICAgICAncHJwJyxcbiAgICAgICdwcmQnLFxuICAgICAgJ3VnJyxcbiAgICAgICd1cicsXG4gICAgICAneWRkJyxcbiAgICAgICd5ZHMnLFxuICAgICAgJ3lpaCcsXG4gICAgICAnamknLFxuICAgICAgJ3lpJyxcbiAgICAgICdoYm8nLFxuICAgICAgJ21lbicsXG4gICAgICAneG1uJyxcbiAgICAgICdmYScsXG4gICAgICAnanByJyxcbiAgICAgICdwZW8nLFxuICAgICAgJ3BlcycsXG4gICAgICAncHJzJyxcbiAgICAgICdkdicsXG4gICAgICAnc2FtJyxcbiAgICAgICdja2InXG4gICAgXTtcblxuICAgIGNvbnN0IGxhbmd1YWdlVXRpbHMgPSB0aGlzLnNlcnZpY2VzPy5sYW5ndWFnZVV0aWxzIHx8IG5ldyBMYW5ndWFnZVV0aWxzKGdldERlZmF1bHRzKCkpIC8vIGZvciB1bmluaXRpYWxpemVkIHVzYWdlXG4gICAgaWYgKGxuZy50b0xvd2VyQ2FzZSgpLmluZGV4T2YoJy1sYXRuJykgPiAxKSByZXR1cm4gJ2x0cic7XG5cbiAgICAvLyB0aGUgbGlzdCBpcyBsb3dlcmNhc2U6IHdpdGggY2xlYW5Db2RlOiBmYWxzZSB0aGUgbGFuZ3VhZ2UgcGFydCBrZWVwcyBpdHMgY2FzaW5nICgnQVInKVxuICAgIHJldHVybiBydGxMbmdzLmluY2x1ZGVzKGxhbmd1YWdlVXRpbHMuZ2V0TGFuZ3VhZ2VQYXJ0RnJvbUNvZGUobG5nKT8udG9Mb3dlckNhc2UoKSkgfHwgbG5nLnRvTG93ZXJDYXNlKCkuaW5kZXhPZignLWFyYWInKSA+IDFcbiAgICAgID8gJ3J0bCdcbiAgICAgIDogJ2x0cic7XG4gIH1cblxuICBzdGF0aWMgY3JlYXRlSW5zdGFuY2Uob3B0aW9ucyA9IHt9LCBjYWxsYmFjaykge1xuICAgIGNvbnN0IGluc3RhbmNlID0gbmV3IEkxOG4ob3B0aW9ucywgY2FsbGJhY2spXG4gICAgaW5zdGFuY2UuY3JlYXRlSW5zdGFuY2UgPSBJMThuLmNyZWF0ZUluc3RhbmNlO1xuICAgIHJldHVybiBpbnN0YW5jZTtcbiAgfVxuXG4gIGNsb25lSW5zdGFuY2Uob3B0aW9ucyA9IHt9LCBjYWxsYmFjayA9IG5vb3ApIHtcbiAgICBjb25zdCBmb3JrUmVzb3VyY2VTdG9yZSA9IG9wdGlvbnMuZm9ya1Jlc291cmNlU3RvcmU7XG4gICAgaWYgKGZvcmtSZXNvdXJjZVN0b3JlKSB7XG4gICAgICBvcHRpb25zID0geyAuLi5vcHRpb25zIH07XG4gICAgICBkZWxldGUgb3B0aW9ucy5mb3JrUmVzb3VyY2VTdG9yZTtcbiAgICB9XG4gICAgLy8gcHJlbG9hZCBpcyBub3QgaW5oZXJpdGVkOiB0aGUgcGFyZW50IGFscmVhZHkgbG9hZGVkIGl0IGludG8gdGhlIHNoYXJlZCBzdG9yZSwgYW5kIHJlLXF1ZXVlaW5nIGl0IG9uIGV2ZXJ5IGNsb25lJ3NcbiAgICAvLyBjaGFuZ2VMYW5ndWFnZSBjb3N0cyBsYW5ndWFnZXMgw5cgbmFtZXNwYWNlcyBwZXIgY2FsbCAoaHR0cHM6Ly9naXRodWIuY29tL2kxOG5leHQvaTE4bmV4dC9pc3N1ZXMvMjQ1MSlcbiAgICBjb25zdCBtZXJnZWRPcHRpb25zID0geyAuLi50aGlzLm9wdGlvbnMsIHByZWxvYWQ6IGZhbHNlLCAuLi5vcHRpb25zLCAuLi57IGlzQ2xvbmU6IHRydWUgfSB9O1xuICAgIGNvbnN0IGNsb25lID0gbmV3IEkxOG4obWVyZ2VkT3B0aW9ucyk7XG4gICAgLy8gYSBjbG9uZSBsb2dzIHRocm91Z2ggaXRzIHBhcmVudCdzIGxvZ2dlciwgb3IgYSBjb3B5IG9mIGl0IHdpdGggaXRzIG93biBkZWJ1ZyBvciBwcmVmaXggKGl0c1xuICAgIC8vIHNlcnZpY2VzLCB0cmFuc2xhdG9yIGluY2x1ZGVkLCBrZWVwIHRoZSBwYXJlbnQncywgYXMgYmVmb3JlKVxuICAgIGNsb25lLmxvZ2dlciA9IG9wdGlvbnMuZGVidWcgIT09IHVuZGVmaW5lZCB8fCBvcHRpb25zLnByZWZpeCAhPT0gdW5kZWZpbmVkXG4gICAgICA/IHRoaXMubG9nZ2VyLmNsb25lKG9wdGlvbnMpXG4gICAgICA6IHRoaXMubG9nZ2VyO1xuICAgIGNvbnN0IG1lbWJlcnNUb0NvcHkgPSBbJ3N0b3JlJywgJ2xhbmd1YWdlJ107XG4gICAgbWVtYmVyc1RvQ29weS5mb3JFYWNoKG0gPT4ge1xuICAgICAgY2xvbmVbbV0gPSB0aGlzW21dO1xuICAgIH0pO1xuICAgIGNsb25lLnNlcnZpY2VzID0geyAuLi50aGlzLnNlcnZpY2VzIH07XG4gICAgLy8gaXQgc2VlcyB3aGF0IGl0cyBwYXJlbnQgcmVnaXN0ZXJzLCBhbHNvIGxhdGVyOyB3aGF0IGl0IHJlZ2lzdGVycyBpdHNlbGYgc3RheXMgaXRzIG93blxuICAgIGNsb25lLnNlcnZpY2VzLnBvc3RQcm9jZXNzb3JzID0gT2JqZWN0LmNyZWF0ZSh0aGlzLnNlcnZpY2VzLnBvc3RQcm9jZXNzb3JzKTtcbiAgICBjbG9uZS5zZXJ2aWNlcy51dGlscyA9IHtcbiAgICAgIC4uLmNsb25lLnNlcnZpY2VzLnV0aWxzLFxuICAgICAgaGFzTG9hZGVkTmFtZXNwYWNlOiBjbG9uZS5oYXNMb2FkZWROYW1lc3BhY2UuYmluZChjbG9uZSksXG4gICAgICByZWxvYWRSZXNvdXJjZXM6IGNsb25lLnJlbG9hZFJlc291cmNlcy5iaW5kKGNsb25lKVxuICAgIH07XG4gICAgaWYgKGZvcmtSZXNvdXJjZVN0b3JlKSB7XG4gICAgICAvLyBmYXN0ZXIgdGhhbiBjb25zdCBjbG9uZWREYXRhID0gSlNPTi5wYXJzZShKU09OLnN0cmluZ2lmeSh0aGlzLnN0b3JlLmRhdGEpKVxuICAgICAgY29uc3QgY29weURhdGEgPSBvYmogPT4ge1xuICAgICAgICBjb25zdCBjb3BpZWQgPSBBcnJheS5pc0FycmF5KG9iaikgPyBbLi4ub2JqXSA6IHsgLi4ub2JqIH07XG4gICAgICAgIE9iamVjdC5rZXlzKGNvcGllZCkuZm9yRWFjaChrID0+IHtcbiAgICAgICAgICBpZiAoY29waWVkW2tdICYmIHR5cGVvZiBjb3BpZWRba10gPT09ICdvYmplY3QnKSBjb3BpZWRba10gPSBjb3B5RGF0YShjb3BpZWRba10pO1xuICAgICAgICB9KTtcbiAgICAgICAgcmV0dXJuIGNvcGllZDtcbiAgICAgIH07XG4gICAgICBjb25zdCBjbG9uZWREYXRhID0gY29weURhdGEodGhpcy5zdG9yZS5kYXRhKTtcbiAgICAgIGNsb25lLnN0b3JlID0gbmV3IFJlc291cmNlU3RvcmUoY2xvbmVkRGF0YSwgbWVyZ2VkT3B0aW9ucywgdGhpcy5sb2dnZXIpO1xuICAgICAgY2xvbmUuc2VydmljZXMucmVzb3VyY2VTdG9yZSA9IGNsb25lLnN0b3JlO1xuICAgIH1cbiAgICAvLyBFbnN1cmUgaW50ZXJwb2xhdGlvbiBvcHRpb25zIGFyZSBhbHdheXMgbWVyZ2VkIHdpdGggZGVmYXVsdHMgd2hlbiBjbG9uaW5nXG4gICAgaWYgKG9wdGlvbnMuaW50ZXJwb2xhdGlvbikge1xuICAgICAgY29uc3QgZGVmT3B0cyA9IGdldERlZmF1bHRzKCk7XG4gICAgICBjb25zdCBtZXJnZWRJbnRlcnBvbGF0aW9uID0geyAuLi5kZWZPcHRzLmludGVycG9sYXRpb24sIC4uLnRoaXMub3B0aW9ucy5pbnRlcnBvbGF0aW9uLCAuLi5vcHRpb25zLmludGVycG9sYXRpb24gfTtcbiAgICAgIGNvbnN0IG1lcmdlZEZvckludGVycG9sYXRvciA9IHsgLi4ubWVyZ2VkT3B0aW9ucywgaW50ZXJwb2xhdGlvbjogbWVyZ2VkSW50ZXJwb2xhdGlvbiB9O1xuICAgICAgY2xvbmUuc2VydmljZXMuaW50ZXJwb2xhdG9yID0gbmV3IEludGVycG9sYXRvcihtZXJnZWRGb3JJbnRlcnBvbGF0b3IsIHRoaXMubG9nZ2VyKTtcbiAgICB9XG4gICAgLy8gdGhlIGNvZGVzIHRoZSBwYXJlbnQgd2FzIGNvbmZpZ3VyZWQgd2l0aCBhdCBpdHMgaW5pdCgpLCBwbHVzIHRob3NlIGluIHRoZSBvcHRpb25zIGdpdmVuIGhlcmU7IG5vdCB0aGVcbiAgICAvLyBsYW5ndWFnZXMgYWRkZWQgdG8gdGhlIHNoYXJlZCBzdG9yZSBzaW5jZVxuICAgIGNsb25lLmNvbmZpZ3VyZWRMbmdzID0gbmV3IFNldChbLi4uKHRoaXMuY29uZmlndXJlZExuZ3MgfHwgW10pLCAuLi5jb25maWd1cmVkTGFuZ3VhZ2VDb2RlcyhvcHRpb25zKV0pO1xuICAgIGNsb25lLnRyYW5zbGF0b3IgPSBuZXcgVHJhbnNsYXRvcihjbG9uZS5zZXJ2aWNlcywgbWVyZ2VkT3B0aW9ucyk7XG4gICAgY2xvbmUudHJhbnNsYXRvci5vbignKicsIChldmVudCwgLi4uYXJncykgPT4ge1xuICAgICAgY2xvbmUuZW1pdChldmVudCwgLi4uYXJncyk7XG4gICAgfSk7XG4gICAgY2xvbmUuaW5pdChtZXJnZWRPcHRpb25zLCBjYWxsYmFjayk7XG4gICAgY2xvbmUudHJhbnNsYXRvci5vcHRpb25zID0gbWVyZ2VkT3B0aW9uczsgLy8gc3luYyBvcHRpb25zXG4gICAgLy8gZGlyZWN0IGNhbGxlcnMgb2YgdGhlIHNoYXJlZCBjb25uZWN0b3IncyBzYXZlTWlzc2luZygpIChpMThuZXh0LWh0dHAtbWlkZGxld2FyZSdzIG1pc3Npbmcga2V5cyByb3V0ZSlcbiAgICAvLyBrZWVwIGNoZWNraW5nIHRoZSBuZXdlc3QgY2xvbmUsIGFzIGJlZm9yZTsgdGhlIHRyYW5zbGF0b3JzIHBhc3MgdGhlIGNoZWNrIG9mIHRoZWlyIG93biBpbnN0YW5jZVxuICAgIGNsb25lLnRyYW5zbGF0b3IuYmFja2VuZENvbm5lY3Rvci5uZXdlc3RDbG9uZUhhc0xvYWRlZE5hbWVzcGFjZSA9IGNsb25lLmhhc0xvYWRlZE5hbWVzcGFjZS5iaW5kKGNsb25lKTtcblxuICAgIHJldHVybiBjbG9uZTtcbiAgfVxuXG4gIHRvSlNPTigpIHtcbiAgICByZXR1cm4ge1xuICAgICAgb3B0aW9uczogdGhpcy5vcHRpb25zLFxuICAgICAgc3RvcmU6IHRoaXMuc3RvcmUsXG4gICAgICBsYW5ndWFnZTogdGhpcy5sYW5ndWFnZSxcbiAgICAgIGxhbmd1YWdlczogdGhpcy5sYW5ndWFnZXMsXG4gICAgICByZXNvbHZlZExhbmd1YWdlOiB0aGlzLnJlc29sdmVkTGFuZ3VhZ2VcbiAgICB9O1xuICB9XG59XG5cbmNvbnN0IGluc3RhbmNlID0gSTE4bi5jcmVhdGVJbnN0YW5jZSgpO1xuXG5leHBvcnQgZGVmYXVsdCBpbnN0YW5jZTtcbiIsImltcG9ydCBpMThuZXh0IGZyb20gJy4vaTE4bmV4dC5qcyc7XG5cbmV4cG9ydCB7IGRlZmF1bHQgYXMga2V5RnJvbVNlbGVjdG9yIH0gZnJvbSAnLi9zZWxlY3Rvci5qcyc7XG5leHBvcnQgeyBpc1NhZmVMYW5ndWFnZUNvZGUgfSBmcm9tICcuL3V0aWxzLmpzJztcblxuZXhwb3J0IGRlZmF1bHQgaTE4bmV4dDtcblxuZXhwb3J0IGNvbnN0IGNyZWF0ZUluc3RhbmNlID0gaTE4bmV4dC5jcmVhdGVJbnN0YW5jZTtcblxuZXhwb3J0IGNvbnN0IGRpciA9IGkxOG5leHQuZGlyO1xuZXhwb3J0IGNvbnN0IGluaXQgPSBpMThuZXh0LmluaXQ7XG5leHBvcnQgY29uc3QgbG9hZFJlc291cmNlcyA9IGkxOG5leHQubG9hZFJlc291cmNlcztcbmV4cG9ydCBjb25zdCByZWxvYWRSZXNvdXJjZXMgPSBpMThuZXh0LnJlbG9hZFJlc291cmNlcztcbmV4cG9ydCBjb25zdCB1c2UgPSBpMThuZXh0LnVzZTtcbmV4cG9ydCBjb25zdCBjaGFuZ2VMYW5ndWFnZSA9IGkxOG5leHQuY2hhbmdlTGFuZ3VhZ2U7XG5leHBvcnQgY29uc3QgZ2V0Rml4ZWRUID0gaTE4bmV4dC5nZXRGaXhlZFQ7XG5leHBvcnQgY29uc3QgdCA9IGkxOG5leHQudDtcbmV4cG9ydCBjb25zdCBleGlzdHMgPSBpMThuZXh0LmV4aXN0cztcbmV4cG9ydCBjb25zdCBzZXREZWZhdWx0TmFtZXNwYWNlID0gaTE4bmV4dC5zZXREZWZhdWx0TmFtZXNwYWNlO1xuZXhwb3J0IGNvbnN0IGhhc0xvYWRlZE5hbWVzcGFjZSA9IGkxOG5leHQuaGFzTG9hZGVkTmFtZXNwYWNlO1xuZXhwb3J0IGNvbnN0IGxvYWROYW1lc3BhY2VzID0gaTE4bmV4dC5sb2FkTmFtZXNwYWNlcztcbmV4cG9ydCBjb25zdCBsb2FkTGFuZ3VhZ2VzID0gaTE4bmV4dC5sb2FkTGFuZ3VhZ2VzO1xuIiwiLyogZXNsaW50LWRpc2FibGVcbiAgICBAdHlwZXNjcmlwdC1lc2xpbnQvbm8tbmFtZXNwYWNlLFxuICAgIEB0eXBlc2NyaXB0LWVzbGludC9uby1leHBsaWNpdC1hbnksXG4gKi9cblxuaW1wb3J0IHtcbiAgICBkZWZhdWx0IGFzIGkxOG5leHQsXG4gICAgdHlwZSBpMThuIGFzIGkxOG5leHRJbnN0YW5jZSxcbiAgICB0eXBlIEZhbGxiYWNrTG5nT2JqTGlzdCBhcyBpMThuZXh0RmFsbGJhY2tMbmdPYmpMaXN0LFxuICAgIHR5cGUgRmFsbGJhY2tMbmcgYXMgaTE4bmV4dEZhbGxiYWNrTG5nLFxuICAgIHR5cGUgSW50ZXJwb2xhdGlvbk9wdGlvbnMgYXMgaTE4bmV4dEludGVycG9sYXRpb25PcHRpb25zLFxuICAgIHR5cGUgUmVhY3RPcHRpb25zIGFzIGkxOG5leHRSZWFjdE9wdGlvbnMsXG4gICAgdHlwZSBJbml0T3B0aW9ucyBhcyBpMThuZXh0SW5pdE9wdGlvbnMsXG4gICAgdHlwZSBUT3B0aW9uc0Jhc2UgYXMgaTE4bmV4dFRPcHRpb25zQmFzZSxcbiAgICB0eXBlIFRPcHRpb25zIGFzIGkxOG5leHRUT3B0aW9ucyxcbiAgICB0eXBlIEV4aXN0c0Z1bmN0aW9uIGFzIGkxOG5leHRFeGlzdHNGdW5jdGlvbixcbiAgICB0eXBlIFdpdGhUIGFzIGkxOG5leHRXaXRoVCxcbiAgICB0eXBlIFRGdW5jdGlvbiBhcyBpMThuZXh0VEZ1bmN0aW9uLFxuICAgIHR5cGUgUmVzb3VyY2UgYXMgaTE4bmV4dFJlc291cmNlLFxuICAgIHR5cGUgUmVzb3VyY2VMYW5ndWFnZSBhcyBpMThuZXh0UmVzb3VyY2VMYW5ndWFnZSxcbiAgICB0eXBlIFJlc291cmNlS2V5IGFzIGkxOG5leHRSZXNvdXJjZUtleSxcbiAgICB0eXBlIEludGVycG9sYXRvciBhcyBpMThuZXh0SW50ZXJwb2xhdG9yLFxuICAgIHR5cGUgUmVzb3VyY2VTdG9yZSBhcyBpMThuZXh0UmVzb3VyY2VTdG9yZSxcbiAgICB0eXBlIFNlcnZpY2VzIGFzIGkxOG5leHRTZXJ2aWNlcyxcbiAgICB0eXBlIE1vZHVsZSBhcyBpMThuZXh0TW9kdWxlLFxuICAgIHR5cGUgQ2FsbGJhY2tFcnJvciBhcyBpMThuZXh0Q2FsbGJhY2tFcnJvcixcbiAgICB0eXBlIFJlYWRDYWxsYmFjayBhcyBpMThuZXh0UmVhZENhbGxiYWNrLFxuICAgIHR5cGUgTXVsdGlSZWFkQ2FsbGJhY2sgYXMgaTE4bmV4dE11bHRpUmVhZENhbGxiYWNrLFxuICAgIHR5cGUgQmFja2VuZE1vZHVsZSBhcyBpMThuZXh0QmFja2VuZE1vZHVsZSxcbiAgICB0eXBlIExhbmd1YWdlRGV0ZWN0b3JNb2R1bGUgYXMgaTE4bmV4dExhbmd1YWdlRGV0ZWN0b3JNb2R1bGUsXG4gICAgdHlwZSBMYW5ndWFnZURldGVjdG9yQXN5bmNNb2R1bGUgYXMgaTE4bmV4dExhbmd1YWdlRGV0ZWN0b3JBc3luY01vZHVsZSxcbiAgICB0eXBlIFBvc3RQcm9jZXNzb3JNb2R1bGUgYXMgaTE4bmV4dFBvc3RQcm9jZXNzb3JNb2R1bGUsXG4gICAgdHlwZSBMb2dnZXJNb2R1bGUgYXMgaTE4bmV4dExvZ2dlck1vZHVsZSxcbiAgICB0eXBlIEkxOG5Gb3JtYXRNb2R1bGUgYXMgaTE4bmV4dEkxOG5Gb3JtYXRNb2R1bGUsXG4gICAgdHlwZSBUaGlyZFBhcnR5TW9kdWxlIGFzIGkxOG5leHRUaGlyZFBhcnR5TW9kdWxlLFxuICAgIHR5cGUgTW9kdWxlcyBhcyBpMThuZXh0TW9kdWxlcyxcbiAgICB0eXBlIE5ld2FibGUgYXMgaTE4bmV4dE5ld2FibGUsXG59IGZyb20gJ2kxOG5leHQnO1xuXG5jb25zdCBpMThuOiBpMThuLmkxOG4gPSBpMThuZXh0O1xuXG5kZWNsYXJlIG5hbWVzcGFjZSBpMThuIHtcbiAgICBleHBvcnQgdHlwZSBpMThuID0gaTE4bmV4dEluc3RhbmNlO1xuICAgIGV4cG9ydCB0eXBlIEZhbGxiYWNrTG5nT2JqTGlzdCA9IGkxOG5leHRGYWxsYmFja0xuZ09iakxpc3Q7XG4gICAgZXhwb3J0IHR5cGUgRmFsbGJhY2tMbmcgPSBpMThuZXh0RmFsbGJhY2tMbmc7XG4gICAgZXhwb3J0IHR5cGUgSW50ZXJwb2xhdGlvbk9wdGlvbnMgPSBpMThuZXh0SW50ZXJwb2xhdGlvbk9wdGlvbnM7XG4gICAgZXhwb3J0IHR5cGUgUmVhY3RPcHRpb25zID0gaTE4bmV4dFJlYWN0T3B0aW9ucztcbiAgICBleHBvcnQgdHlwZSBJbml0T3B0aW9ucyA9IGkxOG5leHRJbml0T3B0aW9ucztcbiAgICBleHBvcnQgdHlwZSBUT3B0aW9uc0Jhc2UgPSBpMThuZXh0VE9wdGlvbnNCYXNlO1xuICAgIGV4cG9ydCB0eXBlIFRPcHRpb25zPFQgZXh0ZW5kcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9IFJlY29yZDxzdHJpbmcsIGFueT4+ID0gaTE4bmV4dFRPcHRpb25zPFQ+O1xuICAgIGV4cG9ydCB0eXBlIEV4aXN0c0Z1bmN0aW9uPEsgZXh0ZW5kcyBzdHJpbmcgPSBzdHJpbmcsIFQgZXh0ZW5kcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9IFJlY29yZDxzdHJpbmcsIGFueT4+ID0gaTE4bmV4dEV4aXN0c0Z1bmN0aW9uPEssIFQ+O1xuICAgIGV4cG9ydCB0eXBlIFdpdGhUID0gaTE4bmV4dFdpdGhUO1xuICAgIGV4cG9ydCB0eXBlIFRGdW5jdGlvbiA9IGkxOG5leHRURnVuY3Rpb247XG4gICAgZXhwb3J0IHR5cGUgUmVzb3VyY2UgPSBpMThuZXh0UmVzb3VyY2U7XG4gICAgZXhwb3J0IHR5cGUgUmVzb3VyY2VMYW5ndWFnZSA9IGkxOG5leHRSZXNvdXJjZUxhbmd1YWdlO1xuICAgIGV4cG9ydCB0eXBlIFJlc291cmNlS2V5ID0gaTE4bmV4dFJlc291cmNlS2V5O1xuICAgIGV4cG9ydCB0eXBlIEludGVycG9sYXRvciA9IGkxOG5leHRJbnRlcnBvbGF0b3I7XG4gICAgZXhwb3J0IHR5cGUgUmVzb3VyY2VTdG9yZSA9IGkxOG5leHRSZXNvdXJjZVN0b3JlO1xuICAgIGV4cG9ydCB0eXBlIFNlcnZpY2VzID0gaTE4bmV4dFNlcnZpY2VzO1xuICAgIGV4cG9ydCB0eXBlIE1vZHVsZSA9IGkxOG5leHRNb2R1bGU7XG4gICAgZXhwb3J0IHR5cGUgQ2FsbGJhY2tFcnJvciA9IGkxOG5leHRDYWxsYmFja0Vycm9yO1xuICAgIGV4cG9ydCB0eXBlIFJlYWRDYWxsYmFjayA9IGkxOG5leHRSZWFkQ2FsbGJhY2s7XG4gICAgZXhwb3J0IHR5cGUgTXVsdGlSZWFkQ2FsbGJhY2sgPSBpMThuZXh0TXVsdGlSZWFkQ2FsbGJhY2s7XG4gICAgZXhwb3J0IHR5cGUgQmFja2VuZE1vZHVsZTxUID0gUmVjb3JkPHN0cmluZywgdW5rbm93bj4+ID0gaTE4bmV4dEJhY2tlbmRNb2R1bGU8VD47XG4gICAgZXhwb3J0IHR5cGUgTGFuZ3VhZ2VEZXRlY3Rvck1vZHVsZSA9IGkxOG5leHRMYW5ndWFnZURldGVjdG9yTW9kdWxlO1xuICAgIGV4cG9ydCB0eXBlIExhbmd1YWdlRGV0ZWN0b3JBc3luY01vZHVsZSA9IGkxOG5leHRMYW5ndWFnZURldGVjdG9yQXN5bmNNb2R1bGU7XG4gICAgZXhwb3J0IHR5cGUgUG9zdFByb2Nlc3Nvck1vZHVsZSA9IGkxOG5leHRQb3N0UHJvY2Vzc29yTW9kdWxlO1xuICAgIGV4cG9ydCB0eXBlIExvZ2dlck1vZHVsZSA9IGkxOG5leHRMb2dnZXJNb2R1bGU7XG4gICAgZXhwb3J0IHR5cGUgSTE4bkZvcm1hdE1vZHVsZSA9IGkxOG5leHRJMThuRm9ybWF0TW9kdWxlO1xuICAgIGV4cG9ydCB0eXBlIFRoaXJkUGFydHlNb2R1bGUgPSBpMThuZXh0VGhpcmRQYXJ0eU1vZHVsZTtcbiAgICBleHBvcnQgdHlwZSBNb2R1bGVzID0gaTE4bmV4dE1vZHVsZXM7XG4gICAgZXhwb3J0IHR5cGUgTmV3YWJsZTxUPiA9IGkxOG5leHROZXdhYmxlPFQ+O1xufVxuXG5leHBvcnQgeyBpMThuIH07XG4iXSwibmFtZXMiOlsidXRpbHNDb3B5IiwiZXNjYXBlIiwidXRpbHNFc2NhcGUiLCJnZXREZWZhdWx0cyIsIkxhbmd1YWdlVXRpbHMiLCJCYWNrZW5kQ29ubmVjdG9yIiwiaTE4bmV4dCJdLCJtYXBwaW5ncyI6Ijs7Ozs7Ozs7Ozs7RUFBTyxNQUFNLFFBQVEsR0FBRyxDQUFDLEdBQUcsS0FBSyxPQUFPLEdBQUcsS0FBSyxRQUFROztFQUV4RDtFQUNPLE1BQU0sS0FBSyxHQUFHLE1BQU07RUFDM0IsRUFBRSxJQUFJLEdBQUc7RUFDVCxFQUFFLElBQUksR0FBRzs7RUFFVCxFQUFFLE1BQU0sT0FBTyxHQUFHLElBQUksT0FBTyxDQUFDLENBQUMsT0FBTyxFQUFFLE1BQU0sS0FBSztFQUNuRCxJQUFJLEdBQUcsR0FBRyxPQUFPO0VBQ2pCLElBQUksR0FBRyxHQUFHLE1BQU07RUFDaEIsRUFBRSxDQUFDLENBQUM7O0VBRUosRUFBRSxPQUFPLENBQUMsT0FBTyxHQUFHLEdBQUc7RUFDdkIsRUFBRSxPQUFPLENBQUMsTUFBTSxHQUFHLEdBQUc7O0VBRXRCLEVBQUUsT0FBTyxPQUFPO0VBQ2hCLENBQUM7O0VBRU0sTUFBTSxVQUFVLEdBQUcsQ0FBQyxNQUFNLEtBQUs7RUFDdEMsRUFBRSxJQUFJLE1BQU0sSUFBSSxJQUFJLEVBQUUsT0FBTyxFQUFFO0VBQy9CLEVBQUUsT0FBTyxNQUFNLENBQUMsTUFBTSxDQUFDO0VBQ3ZCLENBQUM7O0VBRUQ7RUFDQTtFQUNBO0VBQ08sTUFBTSxrQkFBa0IsR0FBRyxDQUFDLElBQUk7RUFDdkMsRUFBRSxRQUFRLENBQUMsSUFBSSxDQUFDO0VBQ2hCLEVBQUUsMEJBQTBCLENBQUMsSUFBSSxDQUFDLElBQUksQ0FBQztFQUN2QyxFQUFFLENBQUMsSUFBSSxDQUFDLFFBQVEsQ0FBQyxJQUFJLENBQUM7RUFDdEIsRUFBRSxDQUFDLENBQUMsV0FBVyxFQUFFLGFBQWEsRUFBRSxXQUFXLENBQUMsQ0FBQyxRQUFRLENBQUMsSUFBSSxDQUFDOztFQUUzRDtFQUNBO0VBQ08sTUFBTSxhQUFhLEdBQUcsQ0FBQyxNQUFNLEtBQUssTUFBTSxFQUFFLFdBQVcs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LEVBQUUsR0FBRyxJQUFJLEVBQUU7RUFDdkIsSUFBSSxJQUFJLElBQUksQ0FBQyxTQUFTLENBQUMsS0FBSyxDQUFDLEVBQUU7RUFDL0IsTUFBTSxNQUFNLE1BQU0sR0FBRyxLQUFLLENBQUMsSUFBSSxDQUFDLElBQUksQ0FBQyxTQUFTLENBQUMsS0FBSyxDQUFDLENBQUMsT0FBTyxFQUFFLENBQUM7RUFDaEUsTUFBTSxNQUFNLENBQUMsT0FBTyxDQUFDLENBQUMsQ0FBQyxRQUFRLEVBQUUsYUFBYSxDQUFDLEtBQUs7RUFDcEQsUUFBUSxLQUFLLElBQUksQ0FBQyxHQUFHLENBQUMsRUFBRSxDQUFDLEdBQUcsYUFBYSxFQUFFLENBQUMsRUFBRSxFQUFFO0VBQ2hELFVBQVUsUUFBUSxDQUFDLEdBQUcsSUFBSSxDQUFDO0VBQzNCLFFBQVE7RUFDUixNQUFNLENBQUMsQ0FBQztFQUNSLElBQUk7O0VBRUosSUFBSSxJQUFJLElBQUksQ0FBQyxTQUFTLENBQUMsR0FBRyxDQUFDLEVBQUU7RUFDN0IsTUFBTSxNQUFNLE1BQU0sR0FBRyxLQUFLLENBQUMsSUFBSSxDQUFDLElBQUksQ0FBQyxTQUFTLENBQUMsR0FBRyxDQUFDLENBQUMsT0FBTyxFQUFFLENBQUM7RUFDOUQsTUFBTSxNQUFNLENBQUMsT0FBTyxDQUFDLENBQUMsQ0FBQyxRQUFRLEVBQUUsYUFBYSxDQUFDLEtBQUs7RUFDcEQsUUFBUSxLQUFLLElBQUksQ0FBQyxHQUFHLENBQUMsRUFBRSxDQUFDLEdBQUcsYUFBYSxFQUFFLENBQUMsRUFBRSxFQUFFO0VBQ2hELFVBQVUsUUFBUSxDQUFDLEtBQUssRUFBRSxHQUFHLElBQUksQ0FBQztFQUNsQyxRQUFRO0VBQ1IsTUFBTSxDQUFDLENBQUM7RUFDUixJQUFJO0VBQ0osRUFBRTtFQUNGOztFQ3RFQTtFQUNBO0VBQ0E7RUFDQTtFQUNBLE1BQU0sZUFBZSxHQUFHLElBQUksT0FBTyxFQUFFOztFQUVyQztFQUNBO0VBQ0EsTUFBTSx1QkFBdUIsR0FBRyxDQUFDLE1BQU0sRUFBRSxHQUFHLElBQUksS0FBSztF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QyxNQUFNLEVBQUUsUUFBUSxFQUFFLENBQUM7RUFDN0MsTUFBTSxPQUFPLElBQUksQ0FBQztFQUNsQixJQUFJOztFQUVKO0VBQ0E7RUFDQSxJQUFJLElBQUksTUFBTTtFQUNkLElBQUksTUFBTSxDQUFDLE1BQU0sQ0FBQyxPQUFPLENBQUMsQ0FBQyxJQUFJLEtBQUs7RUFDcEMsTUFBTSxJQUFJO0VBQ1YsUUFBUSxJQUFJLENBQUMsT0FBTyxDQUFDLElBQUksQ0FBQztFQUMxQixNQUFNLENBQUMsQ0FBQyxPQUFPLENBQUMsRUFBRTtFQUNsQixRQUFRLElBQUksQ0FBQyxNQUFNLEVBQUUsTUFBTSxHQUFHLEVBQUUsS0FBSyxFQUFFLENBQUMsRUFBRTtFQUMxQyxNQUFNO0VBQ04sSUFBSSxDQUFDLENBQUM7RUFDTixJQUFJLElBQUksTUFBTSxFQUFFLE1BQU0sTUFBTSxDQUFDLEtBQUs7RUFDbEMsRUFBRTs7RUFFRixFQUFFLElBQUksQ0FBQyxTQUFTLEVBQUUsVUFBVSxFQUFFLFFBQVEsRUFBRTtFQUN4QyxJQUFJLElBQUksQ0FBQyxjQUFjLENBQUMsU0FBUyxFQUFFLFVBQVUsRUFBRSxFQUFFLEVBQUUsUUFBUSxDQUFDO0VBQzVELEVBQUU7O0VBRUYsRUFBRSxNQUFNLENBQUMsU0FBUyxFQUFFLFVBQVUsRUFBRSxRQUFRLEVBQUU7RUFDMUMsSUFBSSxJQUFJLENBQUMsY0FBYyxDQUFDLFNBQVMsRUFBRSxVQUFVLEVBQUUsRUFBRSxNQUFNLEVBQUUsSUFBSSxFQUFFLEVBQUUsUUFBUSxDQUFDO0VBQzFFLEVBQUU7O0VBRUYsRUFBRSxPQUFPLENBQUMsSUFBSSxFQUFFLE1BQU0sR0FBRyxFQUFFLEVBQUU7RUFDN0IsSUFBSSxNQUFNLENBQUMsR0FBRyxJQUFJLENBQUMsS0FBSyxDQUFDLEdBQUcsQ0FBQztFQUM3QixJQUFJLE1BQU0sR0FBRyxHQUFHLENBQUMsQ0FBQyxDQUFDLENBQUM7RUFDcEIsSUFBSSxNQUFNLEVBQUUsR0FBRyxDQUFDLENBQUMsQ0FBQyxDQUFDOztFQUVuQixJQUFJLElBQUksQ0FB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QUksQ0FBQyxDQUFDLENBQUMsR0FBRyxJQUFJLENBQUMsQ0FBQztFQUNwRCxNQUFNLElBQUksUUFBUSxFQUFFLFFBQVEsQ0FBQyxHQUFHLEVBQUUsQ0FBQyxHQUFHLElBQUksS0FBSyxJQUFJLENBQUMsQ0FBQyxDQUFDLEdBQUcsSUFBSSxDQUFDLENBQUM7RUFDL0QsSUFBSSxDQUFDOztFQUVMLElBQUksTUFBTSxNQUFNLEdBQUcsSUFBSSxJQUFJO0VBQzNCO0VBQ0EsTUFBTSxJQUFJLENBQUMsR0FBRyxJQUFJLENBQUMsSUFBSSxJQUFJLElBQUksQ0FBQyxRQUFRLENBQUMsZ0JBQWdCLEVBQUUsSUFBSSxHQUFHLEVBQUU7RUFDcEU7RUFDQTtFQUNBO0VBQ0E7RUFDQSxNQUFNLE1BQU0sRUFBRSxhQUFhLEVBQUUsR0FBRyxJQUFJLENBQUMsT0FBTztFQUM1QyxNQUFNLElBQUksSUFBSSxJQUFJLENBQUMsYUFBYSxFQUFFO0VBQ2xDLFFBQVEsTUFBTSxRQUFRLEdBQUcsRUFBRSxDQUFDLE1BQU0sQ0FBQyxJQUFJLENBQUMsQ0FBQyxNQUFNLENBQUMsQ0FBQyxDQUFDLEtBQUssQ0FBQyxxQkFBcUIsQ0FBQyxJQUFJLEVBQUUsQ0FBQyxDQUFDLENBQUM7RUFDdkYsUUFBUSxJQUFJLFFBQVEsQ0FBQyxNQUFNLEdBQUcsRUFBRSxDQUFDLE1BQU0sQ0FBQyxJQUFJLENBQUMsQ0FBQyxNQUFNLEVBQUUsSUFBSSxHQUFHLFFBQVE7RUFDckUsTUFBTTtFQUNOO0VBQ0EsTUFBTSxNQUFNLEVBQUUsR0FBRyxRQUFRLENBQUMsSUFBSSxDQUFDLEdBQUcsSUFBSSxHQUFHLElBQUksSUFBSSxJQUFJLENBQUMsQ0FBQyxDQUFDO0VBQ3hELE1BQU0sSUFBSSxDQUFDLEdBQUcsSUFBSSxDQUFDLEtBQUssQ0FBQywyQkFBMkIsQ0FBQyxFQUFFLENBQUMsR0FBRyxFQUFFLEdBQUcsSUFBSSxDQUFDLFFBQVEsQ0FBQyxhQUFhLENBQUMscUJBQXFCLENBQUMsUUFBUSxDQUFDLElBQUksQ0FBQyxHQUFHLENBQUMsSUFBSSxDQUFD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QUcsQ0FBQyxDQUFDLFdBQVc7RUFDaEMsUUFBUSxJQUFJLEVBQUUsSUFBSSxFQUFFLENBQUMsU0FBUyxFQUFFLE9BQU8sRUFBRSxDQUFDO0VBQzFDLE1BQU07RUFDTixJQUFJLENBQUMsQ0FBQyxPQUFPLENBQUMsRUFBRSxtQkFBbUI7O0VBRW5DLElBQUksTUFBTSxPQUFPLEdBQUc7RUFDcEIsTUFBTSxJQUFJO0VBQ1YsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxJQUFJO0VBQ1YsTUFBTSxJQUFJO0VBQ1YsTUFBTSxJQUFJO0VBQ1YsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxJQUFJO0VBQ1YsTUFBTSxJQUFJO0VBQ1YsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gsTUFBTSxLQUFLO0VBQ1gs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LFFBQVEsRUFBRSxJQUFJLENBQUMsUUFBUTtFQUM3QixNQUFNLFNBQVMsRUFBRSxJQUFJLENBQUMsU0FBUztFQUMvQixNQUFNLGdCQUFnQixFQUFFLElBQUksQ0FBQztFQUM3QixLQUFLO0VBQ0wsRUFBRTtFQUNGOztFQUVBLE1BQU0sUUFBUSxHQUFHLElBQUksQ0FBQyxjQUFjLEVBQUU7O0FDbDNCUkcsVUFBTyxDQUFDOztBQUVuQkEsVUFBTyxDQUFDO0FBQ1BBLFVBQU8sQ0FBQztBQUNDQSxVQUFPLENBQUM7QUFDTkEsVUFBTyxDQUFDO0FBQ3BCQSxVQUFPLENBQUM7QUFDR0EsVUFBTyxDQUFDO0FBQ2JBLFVBQU8sQ0FBQztBQUNoQkEsVUFBTyxDQUFDO0FBQ0hBLFVBQU8sQ0FBQztBQUNLQSxVQUFPLENBQUM7QUFDVEEsVUFBTyxDQUFDO0FBQ1pBLFVBQU8sQ0FBQztBQUNUQSxVQUFPLENBQUM7O0VDckJyQzs7O0VBR0c7QUFvQ0gsUUFBTSxJQUFJLEdBQWNBOzs7Ozs7IiwieF9nb29nbGVfaWdub3JlTGlzdCI6WzAsMSwyLDMsNCw1LDYsNyw4LDksMTAsMTEsMTIsMTNdLCJzb3VyY2VSb290IjoiY2RwOi8vL0BjZHAvZXh0ZW5zaW9uLWkxOG4vIn0=