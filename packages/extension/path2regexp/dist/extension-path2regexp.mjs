/*!
 * @cdp/extension-path2regexp 0.9.22
 *   extension for conversion path to regexp library
 */

const DEFAULT_DELIMITER = "/";
const NOOP_VALUE = (value) => value;
const ID_START = /^[$_\p{ID_Start}]$/u;
const ID_CONTINUE = /^[$\u200c\u200d\p{ID_Continue}]$/u;
const ID = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;
/**
 * Null object perf optimization. Faster than `Object.create(null)` and `{ __proto__: null }`.
 */
const NullObject = /* @__PURE__ */ (() => {
    const C = function () { };
    C.prototype = Object.create(null);
    return C;
})();
/**
 * Escape text for stringify to path.
 */
function escapeText(str) {
    return str.replace(/(?=[{}()\[\]+?!:*\\])/g, "\\");
}
/**
 * Escape a regular expression string.
 */
function escape(str) {
    return str.replace(/(?=[.+*?^${}()[\]|/\\])/g, "\\");
}
/**
 * ParseError is thrown when there is an error processing the path.
 */
class PathError extends TypeError {
    originalPath;
    constructor(message, originalPath) {
        super(message +
            (originalPath ? `: ${originalPath}` : "") +
            "; visit https://git.new/pathToRegexpError for info");
        this.originalPath = originalPath;
    }
}
/**
 * Parse a string for the raw tokens.
 */
function parse(str, options = {}) {
    const { encodePath = NOOP_VALUE } = options;
    const chars = [...str];
    let index = 0;
    function consumeUntil(end) {
        const output = [];
        let path = "";
        function writePath() {
            if (!path)
                return;
            output.push({
                type: "text",
                value: encodePath(path),
            });
            path = "";
        }
        while (index < chars.length) {
            const char = chars[index++];
            if (char === end) {
                writePath();
                return output;
            }
            if (char === "\\") {
                if (index === chars.length) {
                    throw new PathError(`Unexpected end after \\ at index ${index}`, str);
                }
                path += chars[index++];
                continue;
            }
            if (char === ":" || char === "*") {
                const type = char === ":" ? "param" : "wildcard";
                let name = "";
                if (ID_START.test(chars[index])) {
                    do {
                        name += chars[index++];
                    } while (ID_CONTINUE.test(chars[index]));
                }
                else if (chars[index] === '"') {
                    let quoteStart = index;
                    while (index < chars.length) {
                        if (chars[++index] === '"') {
                            index++;
                            quoteStart = 0;
                            break;
                        }
                        // Increment over escape characters.
                        if (chars[index] === "\\")
                            index++;
                        name += chars[index];
                    }
                    if (quoteStart) {
                        throw new PathError(`Unterminated quote at index ${quoteStart}`, str);
                    }
                }
                if (!name) {
                    throw new PathError(`Missing parameter name at index ${index}`, str);
                }
                writePath();
                output.push({ type, name });
                continue;
            }
            if (char === "{") {
                writePath();
                output.push({
                    type: "group",
                    tokens: consumeUntil("}"),
                });
                continue;
            }
            if ("}()[]+?!".includes(char)) {
                throw new PathError(`Unexpected ${char} at index ${index - 1}`, str);
            }
            path += char;
        }
        if (end) {
            throw new PathError(`Unexpected end at index ${index}, expected ${end}`, str);
        }
        writePath();
        return output;
    }
    return {
        tokens: consumeUntil(""),
        originalPath: str,
    };
}
/**
 * Compile a string to a template function for the path.
 */
function compile(path, options = {}) {
    const { encode = encodeURIComponent, delimiter = DEFAULT_DELIMITER } = options;
    const data = typeof path === "object" ? path : parse(path, options);
    const fn = tokensToFunction(data.tokens, delimiter, encode);
    return function path(params = {}) {
        const missing = [];
        const path = fn(params, missing);
        if (missing.length) {
            throw new TypeError(`Missing parameters: ${missing.join(", ")}`);
        }
        return path;
    };
}
function tokensToFunction(tokens, delimiter, encode) {
    const encoders = tokens.map((token) => tokenToFunction(token, delimiter, encode));
    return (data, missing) => {
        let result = "";
        for (const encoder of encoders) {
            result += encoder(data, missing);
        }
        return result;
    };
}
/**
 * Convert a single token into a path building function.
 */
function tokenToFunction(token, delimiter, encode) {
    if (token.type === "text")
        return () => token.value;
    if (token.type === "group") {
        const fn = tokensToFunction(token.tokens, delimiter, encode);
        return (data, missing) => {
            const len = missing.length;
            const value = fn(data, missing);
            if (missing.length === len)
                return value;
            missing.length = len; // Reset optional group.
            return "";
        };
    }
    const encodeValue = encode || NOOP_VALUE;
    if (token.type === "wildcard" && encode !== false) {
        return (data, missing) => {
            const value = data[token.name];
            if (value == null) {
                missing.push(token.name);
                return "";
            }
            if (!Array.isArray(value) || value.length === 0) {
                throw new TypeError(`Expected "${token.name}" to be a non-empty array`);
            }
            let result = "";
            for (let i = 0; i < value.length; i++) {
                if (typeof value[i] !== "string") {
                    throw new TypeError(`Expected "${token.name}/${i}" to be a string`);
                }
                if (i > 0)
                    result += delimiter;
                result += encodeValue(value[i]);
            }
            if (!result) {
                throw new TypeError(`Expected "${token.name}" to be a non-empty array`);
            }
            return result;
        };
    }
    return (data, missing) => {
        const value = data[token.name];
        if (value == null) {
            missing.push(token.name);
            return "";
        }
        if (typeof value !== "string" || value.length === 0) {
            throw new TypeError(`Expected "${token.name}" to be a non-empty string`);
        }
        return encodeValue(value);
    };
}
/**
 * Transform a path into a match function.
 */
function match(path, options = {}) {
    const { decode = decodeURIComponent, delimiter = DEFAULT_DELIMITER } = options;
    const { regexp, keys } = pathToRegexp(path, options);
    const decoders = keys.map((key) => {
        if (decode === false)
            return NOOP_VALUE;
        if (key.type === "param")
            return decode;
        return (value) => value.split(delimiter).map(decode);
    });
    return function match(input) {
        const m = regexp.exec(input);
        if (!m)
            return false;
        const path = m[0];
        const params = new NullObject();
        for (let i = 1; i < m.length; i++) {
            if (m[i] === undefined)
                continue;
            const key = keys[i - 1];
            const decoder = decoders[i - 1];
            params[key.name] = decoder(m[i]);
        }
        return { path, params };
    };
}
/**
 * Transform a path into a regular expression and capture keys.
 */
function pathToRegexp(path, options = {}) {
    const { delimiter = DEFAULT_DELIMITER, end = true, sensitive = false, trailing = true, } = options;
    const keys = [];
    let source = "";
    let combinations = 0;
    function process(path) {
        if (Array.isArray(path)) {
            for (const p of path)
                process(p);
            return;
        }
        const data = typeof path === "object" ? path : parse(path, options);
        flatten(data.tokens, 0, [], (tokens) => {
            if (combinations >= 256) {
                throw new PathError("Too many path combinations", data.originalPath);
            }
            if (combinations > 0)
                source += "|";
            source += toRegExpSource(tokens, delimiter, keys, data.originalPath, trailing);
            combinations++;
        });
    }
    process(path);
    let pattern = `^(?:${source})`;
    pattern += end ? "$" : "(?=" + escape(delimiter) + "|$)";
    return { regexp: new RegExp(pattern, sensitive ? "" : "i"), keys };
}
/**
 * Generate a flat list of sequence tokens from the given tokens.
 */
function flatten(tokens, index, result, callback) {
    while (index < tokens.length) {
        const token = tokens[index++];
        if (token.type === "group") {
            const len = result.length;
            flatten(token.tokens, 0, result, (seq) => flatten(tokens, index, seq, callback));
            result.length = len;
            continue;
        }
        result.push(token);
    }
    callback(result);
}
/**
 * Transform a flat sequence of tokens into a regular expression.
 */
function toRegExpSource(tokens, delimiter, keys, originalPath, trailing) {
    let result = "";
    let prefix = "";
    let hasWildcardAhead = false;
    let hasSegmentWildcard = false;
    let wildcardBacktrack = "";
    let index = 0;
    function seekWildcard(index) {
        while (index < tokens.length) {
            const token = tokens[index++];
            if (token.type === "wildcard")
                return true;
        }
        return false;
    }
    function textRemaining(index) {
        let result = "";
        while (index < tokens.length) {
            const token = tokens[index++];
            if (token.type !== "text")
                return result;
            if (token.value.includes(delimiter))
                break;
            result += token.value;
        }
    }
    while (index < tokens.length) {
        const token = tokens[index++];
        if (token.type === "text") {
            const value = escape(token.value);
            result += value;
            wildcardBacktrack += value;
            prefix += token.value;
            if (token.value.includes(delimiter))
                hasSegmentWildcard = false;
            continue;
        }
        if (token.type === "param" || token.type === "wildcard") {
            if (result && !prefix) {
                throw new PathError(`Missing text before "${token.name}" ${token.type}`, originalPath);
            }
            keys.push(token);
            if (token.type === "param") {
                if (hasSegmentWildcard) {
                    const value = negate(delimiter, prefix);
                    result += `(${value}+?|${value}*${escape(prefix)})`;
                }
                else {
                    const text = textRemaining(index);
                    if (text) {
                        result += `(?=(${negate(delimiter, "")}+?)${escape(text)})(?:\\${keys.length})`;
                    }
                    else {
                        result += `(${negate(delimiter, "")}+)`;
                    }
                }
            }
            else {
                // If we had a wildcard, close lookahead and reset.
                if (hasWildcardAhead)
                    result += `)${wildcardBacktrack}`;
                hasWildcardAhead = seekWildcard(index);
                // Lock earlier wildcards; leave the last one greedy.
                result += hasWildcardAhead ? "(?=([^]+?)" : "([^]+)";
                hasSegmentWildcard = true;
                wildcardBacktrack = "";
            }
            wildcardBacktrack += `(?:\\${keys.length})`;
            prefix = "";
            continue;
        }
        throw new TypeError(`Unknown token type: ${token.type}`);
    }
    if (trailing && !prefix.endsWith(delimiter)) {
        result += "(?:" + escape(delimiter) + "$)?";
    }
    return result;
}
/**
 * Block backtracking on previous text/delimiter.
 */
function negate(a, b) {
    if (b.length > a.length)
        return negate(b, a); // Longest string first.
    if (a === b)
        b = ""; // Cleaner regex strings, no duplication.
    if (b.length > 1)
        return `(?:(?!${escape(a)}|${escape(b)})[^])`;
    if (a.length > 1)
        return `(?:(?!${escape(a)})[^${escape(b)}])`;
    return `[^${escape(a + b)}]`;
}
/**
 * Stringify token data into a path string.
 */
function stringify(data) {
    const { tokens } = data;
    let index = 0;
    let value = "";
    while (index < tokens.length) {
        const token = tokens[index++];
        if (token.type === "text") {
            value += escapeText(token.value);
            continue;
        }
        if (token.type === "group") {
            value += "{" + stringify(token) + "}";
            continue;
        }
        if (token.type === "param") {
            value += ":" + stringifyName(token.name, tokens, index);
            continue;
        }
        if (token.type === "wildcard") {
            value += "*" + stringifyName(token.name, tokens, index);
            continue;
        }
        throw new TypeError(`Unknown token type: ${token.type}`);
    }
    return value;
}
/**
 * Wrap a parameter name in quotes, escaping only the characters the parser
 * treats specially inside a quoted name (`"` and `\`). `JSON.stringify` can't
 * be used here because it emits escapes like `\n` that the parser reads back as
 * the literal character `n`, so names with control characters wouldn't survive
 * a `parse` -> `stringify` -> `parse` round trip.
 */
function quoteName(name) {
    return `"${name.replace(/["\\]/g, "\\$&")}"`;
}
/**
 * Stringify a parameter name, escaping when it cannot be emitted directly.
 */
function stringifyName(name, tokens, index) {
    if (!ID.test(name))
        return quoteName(name);
    while (index < tokens.length) {
        const token = tokens[index++];
        if (token.type === "text") {
            if (!token.value)
                continue;
            // Destructuring reads the first *code point*, matching `parse`, which
            // iterates the path with `[...str]`. Indexing with `[0]` would read only the
            // leading surrogate of an astral character, missing that the parser treats
            // the whole character as `ID_Continue` and absorbs it into the name.
            const [first] = token.value;
            if (ID_CONTINUE.test(first))
                return quoteName(name);
        }
        break;
    }
    return name;
}

/* eslint-disable
    @typescript-eslint/no-namespace,
 */
const path2regexp = {
    PathError: PathError,
    parse,
    compile,
    match,
    stringify,
    pathToRegexp,
};

export { path2regexp };
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiZXh0ZW5zaW9uLXBhdGgycmVnZXhwLm1qcyIsInNvdXJjZXMiOlsicGF0aC10by1yZWdleHAvc3JjL2luZGV4LnRzIiwiaW5kZXgudHMiXSwic291cmNlc0NvbnRlbnQiOlsiY29uc3QgREVGQVVMVF9ERUxJTUlURVIgPSBcIi9cIjtcbmNvbnN0IE5PT1BfVkFMVUUgPSAodmFsdWU6IHN0cmluZykgPT4gdmFsdWU7XG5jb25zdCBJRF9TVEFSVCA9IC9eWyRfXFxwe0lEX1N0YXJ0fV0kL3U7XG5jb25zdCBJRF9DT05USU5VRSA9IC9eWyRcXHUyMDBjXFx1MjAwZFxccHtJRF9Db250aW51ZX1dJC91O1xuY29uc3QgSUQgPSAvXlskX1xccHtJRF9TdGFydH1dWyRcXHUyMDBjXFx1MjAwZFxccHtJRF9Db250aW51ZX1dKiQvdTtcblxuLyoqXG4gKiBOdWxsIG9iamVjdCBwZXJmIG9wdGltaXphdGlvbi4gRmFzdGVyIHRoYW4gYE9iamVjdC5jcmVhdGUobnVsbClgIGFuZCBgeyBfX3Byb3RvX186IG51bGwgfWAuXG4gKi9cbmNvbnN0IE51bGxPYmplY3QgPSAvKiBAX19QVVJFX18gKi8gKCgpID0+IHtcbiAgY29uc3QgQyA9IGZ1bmN0aW9uICgpIHt9O1xuICBDLnByb3RvdHlwZSA9IE9iamVjdC5jcmVhdGUobnVsbCk7XG4gIHJldHVybiBDO1xufSkoKSBhcyB1bmtub3duIGFzIHsgbmV3ICgpOiBhbnkgfTtcblxuLyoqXG4gKiBFbmNvZGUgYSBzdHJpbmcgaW50byBhbm90aGVyIHN0cmluZy5cbiAqL1xuZXhwb3J0IHR5cGUgRW5jb2RlID0gKHZhbHVlOiBzdHJpbmcpID0+IHN0cmluZztcblxuLyoqXG4gKiBEZWNvZGUgYSBzdHJpbmcgaW50byBhbm90aGVyIHN0cmluZy5cbiAqL1xuZXhwb3J0IHR5cGUgRGVjb2RlID0gKHZhbHVlOiBzdHJpbmcpID0+IHN0cmluZztcblxuZXhwb3J0IGludGVyZmFjZSBQYXJzZU9wdGlvbnMge1xuICAvKipcbiAgICogQSBmdW5jdGlvbiBmb3IgZW5jb2RpbmcgaW5wdXQgc3RyaW5ncy5cbiAgICovXG4gIGVuY29kZVBhdGg/OiBFbmNvZGU7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgUGF0aFRvUmVnZXhwT3B0aW9ucyB7XG4gIC8qKlxuICAgKiBNYXRjaGVzIHRoZSBwYXRoIGNvbXBsZXRlbHkgd2l0aG91dCB0cmFpbGluZyBjaGFyYWN0ZXJzLiAoZGVmYXVsdDogYHRydWVgKVxuICAgKi9cbiAgZW5kPzogYm9vbGVhbjtcbiAgLyoqXG4gICAqIEFsbG93cyBvcHRpb25hbCB0cmFpbGluZyBkZWxpbWl0ZXIgdG8gbWF0Y2guIChkZWZhdWx0OiBgdHJ1ZWApXG4gICAqL1xuICB0cmFpbGluZz86IGJvb2xlYW47XG4gIC8qKlxuICAgKiBNYXRjaCB3aWxsIGJlIGNhc2Ugc2Vuc2l0aXZlLiAoZGVmYXVsdDogYGZhbHNlYClcbiAgICovXG4gIHNlbnNpdGl2ZT86IGJvb2xlYW47XG4gIC8qKlxuICAgKiBUaGUgZGVmYXVsdCBkZWxpbWl0ZXIgZm9yIHNlZ21lbnRzLiAoZGVmYXVsdDogYCcvJ2ApXG4gICAqL1xuICBkZWxpbWl0ZXI/OiBzdHJpbmc7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgTWF0Y2hPcHRpb25zIGV4dGVuZHMgUGF0aFRvUmVnZXhwT3B0aW9ucyB7XG4gIC8qKlxuICAgKiBGdW5jdGlvbiBmb3IgZGVjb2Rpbmcgc3RyaW5ncyBmb3IgcGFyYW1zLCBvciBgZmFsc2VgIHRvIGRpc2FibGUgZW50aXJlbHkuIChkZWZhdWx0OiBgZGVjb2RlVVJJQ29tcG9uZW50YClcbiAgICovXG4gIGRlY29kZT86IERlY29kZSB8IGZhbHNlO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIENvbXBpbGVPcHRpb25zIHtcbiAgLyoqXG4gICAqIEZ1bmN0aW9uIGZvciBlbmNvZGluZyBpbnB1dCBzdHJpbmdzIGZvciBvdXRwdXQgaW50byB0aGUgcGF0aCwgb3IgYGZhbHNlYCB0byBkaXNhYmxlIGVudGlyZWx5LiAoZGVmYXVsdDogYGVuY29kZVVSSUNvbXBvbmVudGApXG4gICAqL1xuICBlbmNvZGU/OiBFbmNvZGUgfCBmYWxzZTtcbiAgLyoqXG4gICAqIFRoZSBkZWZhdWx0IGRlbGltaXRlciBmb3Igc2VnbWVudHMuIChkZWZhdWx0OiBgJy8nYClcbiAgICovXG4gIGRlbGltaXRlcj86IHN0cmluZztcbn1cblxuLyoqXG4gKiBFc2NhcGUgdGV4dCBmb3Igc3RyaW5naWZ5IHRvIHBhdGguXG4gKi9cbmZ1bmN0aW9uIGVzY2FwZVRleHQoc3RyOiBzdHJpbmcpIHtcbiAgcmV0dXJuIHN0ci5yZXBsYWNlKC8oPz1be30oKVxcW1xcXSs/IToqXFxcXF0pL2csIFwiXFxcXFwiKTtcbn1cblxuLyoqXG4gKiBFc2NhcGUgYSByZWd1bGFyIGV4cHJlc3Npb24gc3RyaW5nLlxuICovXG5mdW5jdGlvbiBlc2NhcGUoc3RyOiBzdHJpbmcpIHtcbiAgcmV0dXJuIHN0ci5yZXBsYWNlKC8oPz1bLisqP14ke30oKVtcXF18L1xcXFxdKS9nLCBcIlxcXFxcIik7XG59XG5cbi8qKlxuICogUGxhaW4gdGV4dC5cbiAqL1xuZXhwb3J0IGludGVyZmFjZSBUZXh0IHtcbiAgdHlwZTogXCJ0ZXh0XCI7XG4gIHZhbHVlOiBzdHJpbmc7XG59XG5cbi8qKlxuICogQSBwYXJhbWV0ZXIgZGVzaWduZWQgdG8gbWF0Y2ggYXJiaXRyYXJ5IHRleHQgd2l0aGluIGEgc2VnbWVudC5cbiAqL1xuZXhwb3J0IGludGVyZmFjZSBQYXJhbWV0ZXIge1xuICB0eXBlOiBcInBhcmFtXCI7XG4gIG5hbWU6IHN0cmluZztcbn1cblxuLyoqXG4gKiBBIHdpbGRjYXJkIHBhcmFtZXRlciBkZXNpZ25lZCB0byBtYXRjaCBtdWx0aXBsZSBzZWdtZW50cy5cbiAqL1xuZXhwb3J0IGludGVyZmFjZSBXaWxkY2FyZCB7XG4gIHR5cGU6IFwid2lsZGNhcmRcIjtcbiAgbmFtZTogc3RyaW5nO1xufVxuXG4vKipcbiAqIEEgc2V0IG9mIHBvc3NpYmxlIHRva2VucyB0byBleHBhbmQgd2hlbiBtYXRjaGluZy5cbiAqL1xuZXhwb3J0IGludGVyZmFjZSBHcm91cCB7XG4gIHR5cGU6IFwiZ3JvdXBcIjtcbiAgdG9rZW5zOiByZWFkb25seSBUb2tlbltdO1xufVxuXG4vKipcbiAqIFRva2VucyB0aGF0IGNvcnJlc3BvbmRzIHdpdGggYSByZWdleHAgY2FwdHVyZS5cbiAqL1xuZXhwb3J0IHR5cGUgS2V5ID0gUGFyYW1ldGVyIHwgV2lsZGNhcmQ7XG5cbi8qKlxuICogQSBzZXF1ZW5jZSBvZiBwYXRoIG1hdGNoIGNoYXJhY3RlcnMuXG4gKi9cbmV4cG9ydCB0eXBlIFRva2VuID0gVGV4dCB8IFBhcmFtZXRlciB8IFdpbGRjYXJkIHwgR3JvdXA7XG5cbi8qKlxuICogVG9rZW5pemVkIHBhdGggaW5zdGFuY2UuXG4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgVG9rZW5EYXRhIHtcbiAgdG9rZW5zOiByZWFkb25seSBUb2tlbltdO1xuICBvcmlnaW5hbFBhdGg/OiBzdHJpbmc7XG59XG5cbi8qKlxuICogUGFyc2VFcnJvciBpcyB0aHJvd24gd2hlbiB0aGVyZSBpcyBhbiBlcnJvciBwcm9jZXNzaW5nIHRoZSBwYXRoLlxuICovXG5leHBvcnQgY2xhc3MgUGF0aEVycm9yIGV4dGVuZHMgVHlwZUVycm9yIHtcbiAgY29uc3RydWN0b3IoXG4gICAgbWVzc2FnZTogc3RyaW5nLFxuICAgIHB1YmxpYyByZWFkb25seSBvcmlnaW5hbFBhdGg6IHN0cmluZyB8IHVuZGVmaW5lZCxcbiAgKSB7XG4gICAgc3VwZXIoXG4gICAgICBtZXNzYWdlICtcbiAgICAgICAgKG9yaWdpbmFsUGF0aCA/IGA6ICR7b3JpZ2luYWxQYXRofWAgOiBcIlwiKSArXG4gICAgICAgIFwiOyB2aXNpdCBodHRwczovL2dpdC5uZXcvcGF0aFRvUmVnZXhwRXJyb3IgZm9yIGluZm9cIixcbiAgICApO1xuICB9XG59XG5cbi8qKlxuICogUGFyc2UgYSBzdHJpbmcgZm9yIHRoZSByYXcgdG9rZW5zLlxuICovXG5leHBvcnQgZnVuY3Rpb24gcGFyc2Uoc3RyOiBzdHJpbmcsIG9wdGlvbnM6IFBhcnNlT3B0aW9ucyA9IHt9KTogVG9rZW5EYXRhIHtcbiAgY29uc3QgeyBlbmNvZGVQYXRoID0gTk9PUF9WQUxVRSB9ID0gb3B0aW9ucztcbiAgY29uc3QgY2hhcnMgPSBbLi4uc3RyXTtcbiAgbGV0IGluZGV4ID0gMDtcblxuICBmdW5jdGlvbiBjb25zdW1lVW50aWwoZW5kOiBzdHJpbmcpOiBUb2tlbltdIHtcbiAgICBjb25zdCBvdXRwdXQ6IFRva2VuW10gPSBbXTtcbiAgICBsZXQgcGF0aCA9IFwiXCI7XG5cbiAgICBmdW5jdGlvbiB3cml0ZVBhdGgoKSB7XG4gICAgICBpZiAoIXBhdGgpIHJldHVybjtcbiAgICAgIG91dHB1dC5wdXNoKHtcbiAgICAgICAgdHlwZTogXCJ0ZXh0XCIsXG4gICAgICAgIHZhbHVlOiBlbmNvZGVQYXRoKHBhdGgpLFxuICAgICAgfSk7XG4gICAgICBwYXRoID0gXCJcIjtcbiAgICB9XG5cbiAgICB3aGlsZSAoaW5kZXggPCBjaGFycy5sZW5ndGgpIHtcbiAgICAgIGNvbnN0IGNoYXIgPSBjaGFyc1tpbmRleCsrXTtcblxuICAgICAgaWYgKGNoYXIgPT09IGVuZCkge1xuICAgICAgICB3cml0ZVBhdGgoKTtcbiAgICAgICAgcmV0dXJuIG91dHB1dDtcbiAgICAgIH1cblxuICAgICAgaWYgKGNoYXIgPT09IFwiXFxcXFwiKSB7XG4gICAgICAgIGlmIChpbmRleCA9PT0gY2hhcnMubGVuZ3RoKSB7XG4gICAgICAgICAgdGhyb3cgbmV3IFBhdGhFcnJvcihgVW5leHBlY3RlZCBlbmQgYWZ0ZXIgXFxcXCBhdCBpbmRleCAke2luZGV4fWAsIHN0cik7XG4gICAgICAgIH1cblxuICAgICAgICBwYXRoICs9IGNoYXJzW2luZGV4KytdO1xuICAgICAgICBjb250aW51ZTtcbiAgICAgIH1cblxuICAgICAgaWYgKGNoYXIgPT09IFwiOlwiIHx8IGNoYXIgPT09IFwiKlwiKSB7XG4gICAgICAgIGNvbnN0IHR5cGUgPSBjaGFyID09PSBcIjpcIiA/IFwicGFyYW1cIiA6IFwid2lsZGNhcmRcIjtcbiAgICAgICAgbGV0IG5hbWUgPSBcIlwiO1xuXG4gICAgICAgIGlmIChJRF9TVEFSVC50ZXN0KGNoYXJzW2luZGV4XSkpIHtcbiAgICAgICAgICBkbyB7XG4gICAgICAgICAgICBuYW1lICs9IGNoYXJzW2luZGV4KytdO1xuICAgICAgICAgIH0gd2hpbGUgKElEX0NPTlRJTlVFLnRlc3QoY2hhcnNbaW5kZXhdKSk7XG4gICAgICAgIH0gZWxzZSBpZiAoY2hhcnNbaW5kZXhdID09PSAnXCInKSB7XG4gICAgICAgICAgbGV0IHF1b3RlU3RhcnQgPSBpbmRleDtcblxuICAgICAgICAgIHdoaWxlIChpbmRleCA8IGNoYXJzLmxlbmd0aCkge1xuICAgICAgICAgICAgaWYgKGNoYXJzWysraW5kZXhdID09PSAnXCInKSB7XG4gICAgICAgICAgICAgIGluZGV4Kys7XG4gICAgICAgICAgICAgIHF1b3RlU3RhcnQgPSAwO1xuICAgICAgICAgICAgICBicmVhaztcbiAgICAgICAgICAgIH1cblxuICAgICAgICAgICAgLy8gSW5jcmVtZW50IG92ZXIgZXNjYXBlIGNoYXJhY3RlcnMuXG4gICAgICAgICAgICBpZiAoY2hhcnNbaW5kZXhdID09PSBcIlxcXFxcIikgaW5kZXgrKztcblxuICAgICAgICAgICAgbmFtZSArPSBjaGFyc1tpbmRleF07XG4gICAgICAgICAgfVxuXG4gICAgICAgICAgaWYgKHF1b3RlU3RhcnQpIHtcbiAgICAgICAgICAgIHRocm93IG5ldyBQYXRoRXJyb3IoXG4gICAgICAgICAgICAgIGBVbnRlcm1pbmF0ZWQgcXVvdGUgYXQgaW5kZXggJHtxdW90ZVN0YXJ0fWAsXG4gICAgICAgICAgICAgIHN0cixcbiAgICAgICAgICAgICk7XG4gICAgICAgICAgfVxuICAgICAgICB9XG5cbiAgICAgICAgaWYgKCFuYW1lKSB7XG4gICAgICAgICAgdGhyb3cgbmV3IFBhdGhFcnJvcihgTWlzc2luZyBwYXJhbWV0ZXIgbmFtZSBhdCBpbmRleCAke2luZGV4fWAsIHN0cik7XG4gICAgICAgIH1cblxuICAgICAgICB3cml0ZVBhdGgoKTtcbiAgICAgICAgb3V0cHV0LnB1c2goeyB0eXBlLCBuYW1lIH0pO1xuICAgICAgICBjb250aW51ZTtcbiAgICAgIH1cblxuICAgICAgaWYgKGNoYXIgPT09IFwie1wiKSB7XG4gICAgICAgIHdyaXRlUGF0aCgpO1xuICAgICAgICBvdXRwdXQucHVzaCh7XG4gICAgICAgICAgdHlwZTogXCJncm91cFwiLFxuICAgICAgICAgIHRva2VuczogY29uc3VtZVVudGlsKFwifVwiKSxcbiAgICAgICAgfSk7XG4gICAgICAgIGNvbnRpbnVlO1xuICAgICAgfVxuXG4gICAgICBpZiAoXCJ9KClbXSs/IVwiLmluY2x1ZGVzKGNoYXIpKSB7XG4gICAgICAgIHRocm93IG5ldyBQYXRoRXJyb3IoYFVuZXhwZWN0ZWQgJHtjaGFyfSBhdCBpbmRleCAke2luZGV4IC0gMX1gLCBzdHIpO1xuICAgICAgfVxuXG4gICAgICBwYXRoICs9IGNoYXI7XG4gICAgfVxuXG4gICAgaWYgKGVuZCkge1xuICAgICAgdGhyb3cgbmV3IFBhdGhFcnJvcihcbiAgICAgICAgYFVuZXhwZWN0ZWQgZW5kIGF0IGluZGV4ICR7aW5kZXh9LCBleHBlY3RlZCAke2VuZH1gLFxuICAgICAgICBzdHIsXG4gICAgICApO1xuICAgIH1cblxuICAgIHdyaXRlUGF0aCgpO1xuICAgIHJldHVybiBvdXRwdXQ7XG4gIH1cblxuICByZXR1cm4ge1xuICAgIHRva2VuczogY29uc3VtZVVudGlsKFwiXCIpLFxuICAgIG9yaWdpbmFsUGF0aDogc3RyLFxuICB9O1xufVxuXG4vKipcbiAqIENvbXBpbGUgYSBzdHJpbmcgdG8gYSB0ZW1wbGF0ZSBmdW5jdGlvbiBmb3IgdGhlIHBhdGguXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjb21waWxlPFAgZXh0ZW5kcyBQYXJhbURhdGEgPSBQYXJhbURhdGE+KFxuICBwYXRoOiBQYXRoLFxuICBvcHRpb25zOiBDb21waWxlT3B0aW9ucyAmIFBhcnNlT3B0aW9ucyA9IHt9LFxuKSB7XG4gIGNvbnN0IHsgZW5jb2RlID0gZW5jb2RlVVJJQ29tcG9uZW50LCBkZWxpbWl0ZXIgPSBERUZBVUxUX0RFTElNSVRFUiB9ID1cbiAgICBvcHRpb25zO1xuICBjb25zdCBkYXRhID0gdHlwZW9mIHBhdGggPT09IFwib2JqZWN0XCIgPyBwYXRoIDogcGFyc2UocGF0aCwgb3B0aW9ucyk7XG4gIGNvbnN0IGZuID0gdG9rZW5zVG9GdW5jdGlvbihkYXRhLnRva2VucywgZGVsaW1pdGVyLCBlbmNvZGUpO1xuXG4gIHJldHVybiBmdW5jdGlvbiBwYXRoKHBhcmFtczogUCA9IHt9IGFzIFApIHtcbiAgICBjb25zdCBtaXNzaW5nOiBzdHJpbmdbXSA9IFtdO1xuICAgIGNvbnN0IHBhdGggPSBmbihwYXJhbXMsIG1pc3NpbmcpO1xuXG4gICAgaWYgKG1pc3NpbmcubGVuZ3RoKSB7XG4gICAgICB0aHJvdyBuZXcgVHlwZUVycm9yKGBNaXNzaW5nIHBhcmFtZXRlcnM6ICR7bWlzc2luZy5qb2luKFwiLCBcIil9YCk7XG4gICAgfVxuXG4gICAgcmV0dXJuIHBhdGg7XG4gIH07XG59XG5cbmV4cG9ydCB0eXBlIFBhcmFtRGF0YSA9IFBhcnRpYWw8UmVjb3JkPHN0cmluZywgc3RyaW5nIHwgc3RyaW5nW10+PjtcbmV4cG9ydCB0eXBlIFBhdGhGdW5jdGlvbjxQIGV4dGVuZHMgUGFyYW1EYXRhPiA9IChkYXRhPzogUCkgPT4gc3RyaW5nO1xuXG4vKipcbiAqIEludGVybmFsIHBhdGggYnVpbGRlciBmdW5jdGlvbi5cbiAqL1xudHlwZSBUb2tlbkVuY29kZXIgPSAoZGF0YTogUGFyYW1EYXRhLCBtaXNzaW5nOiBzdHJpbmdbXSkgPT4gc3RyaW5nO1xuXG5mdW5jdGlvbiB0b2tlbnNUb0Z1bmN0aW9uKFxuICB0b2tlbnM6IHJlYWRvbmx5IFRva2VuW10sXG4gIGRlbGltaXRlcjogc3RyaW5nLFxuICBlbmNvZGU6IEVuY29kZSB8IGZhbHNlLFxuKTogVG9rZW5FbmNvZGVyIHtcbiAgY29uc3QgZW5jb2RlcnMgPSB0b2tlbnMubWFwKCh0b2tlbikgPT5cbiAgICB0b2tlblRvRnVuY3Rpb24odG9rZW4sIGRlbGltaXRlciwgZW5jb2RlKSxcbiAgKTtcblxuICByZXR1cm4gKGRhdGE6IFBhcmFtRGF0YSwgbWlzc2luZzogc3RyaW5nW10pID0+IHtcbiAgICBsZXQgcmVzdWx0ID0gXCJcIjtcblxuICAgIGZvciAoY29uc3QgZW5jb2RlciBvZiBlbmNvZGVycykge1xuICAgICAgcmVzdWx0ICs9IGVuY29kZXIoZGF0YSwgbWlzc2luZyk7XG4gICAgfVxuXG4gICAgcmV0dXJuIHJlc3VsdDtcbiAgfTtcbn1cblxuLyoqXG4gKiBDb252ZXJ0IGEgc2luZ2xlIHRva2VuIGludG8gYSBwYXRoIGJ1aWxkaW5nIGZ1bmN0aW9uLlxuICovXG5mdW5jdGlvbiB0b2tlblRvRnVuY3Rpb24oXG4gIHRva2VuOiBUb2tlbixcbiAgZGVsaW1pdGVyOiBzdHJpbmcsXG4gIGVuY29kZTogRW5jb2RlIHwgZmFsc2UsXG4pOiBUb2tlbkVuY29kZXIge1xuICBpZiAodG9rZW4udHlwZSA9PT0gXCJ0ZXh0XCIpIHJldHVybiAoKSA9PiB0b2tlbi52YWx1ZTtcblxuICBpZiAodG9rZW4udHlwZSA9PT0gXCJncm91cFwiKSB7XG4gICAgY29uc3QgZm4gPSB0b2tlbnNUb0Z1bmN0aW9uKHRva2VuLnRva2VucywgZGVsaW1pdGVyLCBlbmNvZGUpO1xuXG4gICAgcmV0dXJuIChkYXRhLCBtaXNzaW5nKSA9PiB7XG4gICAgICBjb25zdCBsZW4gPSBtaXNzaW5nLmxlbmd0aDtcbiAgICAgIGNvbnN0IHZhbHVlID0gZm4oZGF0YSwgbWlzc2luZyk7XG4gICAgICBpZiAobWlzc2luZy5sZW5ndGggPT09IGxlbikgcmV0dXJuIHZhbHVlO1xuXG4gICAgICBtaXNzaW5nLmxlbmd0aCA9IGxlbjsgLy8gUmVzZXQgb3B0aW9uYWwgZ3JvdXAuXG4gICAgICByZXR1cm4gXCJcIjtcbiAgICB9O1xuICB9XG5cbiAgY29uc3QgZW5jb2RlVmFsdWUgPSBlbmNvZGUgfHwgTk9PUF9WQUxVRTtcblxuICBpZiAodG9rZW4udHlwZSA9PT0gXCJ3aWxkY2FyZFwiICYmIGVuY29kZSAhPT0gZmFsc2UpIHtcbiAgICByZXR1cm4gKGRhdGEsIG1pc3NpbmcpID0+IHtcbiAgICAgIGNvbnN0IHZhbHVlID0gZGF0YVt0b2tlbi5uYW1lXTtcbiAgICAgIGlmICh2YWx1ZSA9PSBudWxsKSB7XG4gICAgICAgIG1pc3NpbmcucHVzaCh0b2tlbi5uYW1lKTtcbiAgICAgICAgcmV0dXJuIFwiXCI7XG4gICAgICB9XG5cbiAgICAgIGlmICghQXJyYXkuaXNBcnJheSh2YWx1ZSkgfHwgdmFsdWUubGVuZ3RoID09PSAwKSB7XG4gICAgICAgIHRocm93IG5ldyBUeXBlRXJyb3IoYEV4cGVjdGVkIFwiJHt0b2tlbi5uYW1lfVwiIHRvIGJlIGEgbm9uLWVtcHR5IGFycmF5YCk7XG4gICAgICB9XG5cbiAgICAgIGxldCByZXN1bHQgPSBcIlwiO1xuXG4gICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHZhbHVlLmxlbmd0aDsgaSsrKSB7XG4gICAgICAgIGlmICh0eXBlb2YgdmFsdWVbaV0gIT09IFwic3RyaW5nXCIpIHtcbiAgICAgICAgICB0aHJvdyBuZXcgVHlwZUVycm9yKGBFeHBlY3RlZCBcIiR7dG9rZW4ubmFtZX0vJHtpfVwiIHRvIGJlIGEgc3RyaW5nYCk7XG4gICAgICAgIH1cblxuICAgICAgICBpZiAoaSA+IDApIHJlc3VsdCArPSBkZWxpbWl0ZXI7XG4gICAgICAgIHJlc3VsdCArPSBlbmNvZGVWYWx1ZSh2YWx1ZVtpXSk7XG4gICAgICB9XG5cbiAgICAgIGlmICghcmVzdWx0KSB7XG4gICAgICAgIHRocm93IG5ldyBUeXBlRXJyb3IoYEV4cGVjdGVkIFwiJHt0b2tlbi5uYW1lfVwiIHRvIGJlIGEgbm9uLWVtcHR5IGFycmF5YCk7XG4gICAgICB9XG5cbiAgICAgIHJldHVybiByZXN1bHQ7XG4gICAgfTtcbiAgfVxuXG4gIHJldHVybiAoZGF0YSwgbWlzc2luZykgPT4ge1xuICAgIGNvbnN0IHZhbHVlID0gZGF0YVt0b2tlbi5uYW1lXTtcbiAgICBpZiAodmFsdWUgPT0gbnVsbCkge1xuICAgICAgbWlzc2luZy5wdXNoKHRva2VuLm5hbWUpO1xuICAgICAgcmV0dXJuIFwiXCI7XG4gICAgfVxuXG4gICAgaWYgKHR5cGVvZiB2YWx1ZSAhPT0gXCJzdHJpbmdcIiB8fCB2YWx1ZS5sZW5ndGggPT09IDApIHtcbiAgICAgIHRocm93IG5ldyBUeXBlRXJyb3IoYEV4cGVjdGVkIFwiJHt0b2tlbi5uYW1lfVwiIHRvIGJlIGEgbm9uLWVtcHR5IHN0cmluZ2ApO1xuICAgIH1cblxuICAgIHJldHVybiBlbmNvZGVWYWx1ZSh2YWx1ZSk7XG4gIH07XG59XG5cbi8qKlxuICogQSBtYXRjaCByZXN1bHQgY29udGFpbnMgZGF0YSBhYm91dCB0aGUgcGF0aCBtYXRjaC5cbiAqL1xuZXhwb3J0IGludGVyZmFjZSBNYXRjaFJlc3VsdDxQIGV4dGVuZHMgUGFyYW1EYXRhPiB7XG4gIHBhdGg6IHN0cmluZztcbiAgcGFyYW1zOiBQO1xufVxuXG4vKipcbiAqIEEgbWF0Y2ggaXMgZWl0aGVyIGBmYWxzZWAgKG5vIG1hdGNoKSBvciBhIG1hdGNoIHJlc3VsdC5cbiAqL1xuZXhwb3J0IHR5cGUgTWF0Y2g8UCBleHRlbmRzIFBhcmFtRGF0YT4gPSBmYWxzZSB8IE1hdGNoUmVzdWx0PFA+O1xuXG4vKipcbiAqIFRoZSBtYXRjaCBmdW5jdGlvbiB0YWtlcyBhIHN0cmluZyBhbmQgcmV0dXJucyB3aGV0aGVyIGl0IG1hdGNoZWQgdGhlIHBhdGguXG4gKi9cbmV4cG9ydCB0eXBlIE1hdGNoRnVuY3Rpb248UCBleHRlbmRzIFBhcmFtRGF0YT4gPSAocGF0aDogc3RyaW5nKSA9PiBNYXRjaDxQPjtcblxuLyoqXG4gKiBTdXBwb3J0ZWQgcGF0aCBpbnB1dHMuXG4gKi9cbmV4cG9ydCB0eXBlIFBhdGggPSBzdHJpbmcgfCBUb2tlbkRhdGE7XG5cbi8qKlxuICogVHJhbnNmb3JtIGEgcGF0aCBpbnRvIGEgbWF0Y2ggZnVuY3Rpb24uXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBtYXRjaDxQIGV4dGVuZHMgUGFyYW1EYXRhPihcbiAgcGF0aDogUGF0aCB8IFBhdGhbXSxcbiAgb3B0aW9uczogTWF0Y2hPcHRpb25zICYgUGFyc2VPcHRpb25zID0ge30sXG4pOiBNYXRjaEZ1bmN0aW9uPFA+IHtcbiAgY29uc3QgeyBkZWNvZGUgPSBkZWNvZGVVUklDb21wb25lbnQsIGRlbGltaXRlciA9IERFRkFVTFRfREVMSU1JVEVSIH0gPVxuICAgIG9wdGlvbnM7XG4gIGNvbnN0IHsgcmVnZXhwLCBrZXlzIH0gPSBwYXRoVG9SZWdleHAocGF0aCwgb3B0aW9ucyk7XG5cbiAgY29uc3QgZGVjb2RlcnMgPSBrZXlzLm1hcCgoa2V5KSA9PiB7XG4gICAgaWYgKGRlY29kZSA9PT0gZmFsc2UpIHJldHVybiBOT09QX1ZBTFVFO1xuICAgIGlmIChrZXkudHlwZSA9PT0gXCJwYXJhbVwiKSByZXR1cm4gZGVjb2RlO1xuICAgIHJldHVybiAodmFsdWU6IHN0cmluZykgPT4gdmFsdWUuc3BsaXQoZGVsaW1pdGVyKS5tYXAoZGVjb2RlKTtcbiAgfSk7XG5cbiAgcmV0dXJuIGZ1bmN0aW9uIG1hdGNoKGlucHV0OiBzdHJpbmcpIHtcbiAgICBjb25zdCBtID0gcmVnZXhwLmV4ZWMoaW5wdXQpO1xuICAgIGlmICghbSkgcmV0dXJuIGZhbHNlO1xuXG4gICAgY29uc3QgcGF0aCA9IG1bMF07XG4gICAgY29uc3QgcGFyYW1zID0gbmV3IE51bGxPYmplY3QoKTtcblxuICAgIGZvciAobGV0IGkgPSAxOyBpIDwgbS5sZW5ndGg7IGkrKykge1xuICAgICAgaWYgKG1baV0gPT09IHVuZGVmaW5lZCkgY29udGludWU7XG5cbiAgICAgIGNvbnN0IGtleSA9IGtleXNbaSAtIDFdO1xuICAgICAgY29uc3QgZGVjb2RlciA9IGRlY29kZXJzW2kgLSAxXTtcbiAgICAgIHBhcmFtc1trZXkubmFtZV0gPSBkZWNvZGVyKG1baV0pO1xuICAgIH1cblxuICAgIHJldHVybiB7IHBhdGgsIHBhcmFtcyB9O1xuICB9O1xufVxuXG4vKipcbiAqIFRyYW5zZm9ybSBhIHBhdGggaW50byBhIHJlZ3VsYXIgZXhwcmVzc2lvbiBhbmQgY2FwdHVyZSBrZXlzLlxuICovXG5leHBvcnQgZnVuY3Rpb24gcGF0aFRvUmVnZXhwKFxuICBwYXRoOiBQYXRoIHwgUGF0aFtdLFxuICBvcHRpb25zOiBQYXRoVG9SZWdleHBPcHRpb25zICYgUGFyc2VPcHRpb25zID0ge30sXG4pIHtcbiAgY29uc3Qge1xuICAgIGRlbGltaXRlciA9IERFRkFVTFRfREVMSU1JVEVSLFxuICAgIGVuZCA9IHRydWUsXG4gICAgc2Vuc2l0aXZlID0gZmFsc2UsXG4gICAgdHJhaWxpbmcgPSB0cnVlLFxuICB9ID0gb3B0aW9ucztcbiAgY29uc3Qga2V5czogS2V5W10gPSBbXTtcbiAgbGV0IHNvdXJjZSA9IFwiXCI7XG4gIGxldCBjb21iaW5hdGlvbnMgPSAwO1xuXG4gIGZ1bmN0aW9uIHByb2Nlc3MocGF0aDogUGF0aCB8IFBhdGhbXSkge1xuICAgIGlmIChBcnJheS5pc0FycmF5KHBhdGgpKSB7XG4gICAgICBmb3IgKGNvbnN0IHAgb2YgcGF0aCkgcHJvY2VzcyhwKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBjb25zdCBkYXRhID0gdHlwZW9mIHBhdGggPT09IFwib2JqZWN0XCIgPyBwYXRoIDogcGFyc2UocGF0aCwgb3B0aW9ucyk7XG4gICAgZmxhdHRlbihkYXRhLnRva2VucywgMCwgW10sICh0b2tlbnMpID0+IHtcbiAgICAgIGlmIChjb21iaW5hdGlvbnMgPj0gMjU2KSB7XG4gICAgICAgIHRocm93IG5ldyBQYXRoRXJyb3IoXCJUb28gbWFueSBwYXRoIGNvbWJpbmF0aW9uc1wiLCBkYXRhLm9yaWdpbmFsUGF0aCk7XG4gICAgICB9XG5cbiAgICAgIGlmIChjb21iaW5hdGlvbnMgPiAwKSBzb3VyY2UgKz0gXCJ8XCI7XG4gICAgICBzb3VyY2UgKz0gdG9SZWdFeHBTb3VyY2UoXG4gICAgICAgIHRva2VucyxcbiAgICAgICAgZGVsaW1pdGVyLFxuICAgICAgICBrZXlzLFxuICAgICAgICBkYXRhLm9yaWdpbmFsUGF0aCxcbiAgICAgICAgdHJhaWxpbmcsXG4gICAgICApO1xuICAgICAgY29tYmluYXRpb25zKys7XG4gICAgfSk7XG4gIH1cblxuICBwcm9jZXNzKHBhdGgpO1xuXG4gIGxldCBwYXR0ZXJuID0gYF4oPzoke3NvdXJjZX0pYDtcbiAgcGF0dGVybiArPSBlbmQgPyBcIiRcIiA6IFwiKD89XCIgKyBlc2NhcGUoZGVsaW1pdGVyKSArIFwifCQpXCI7XG5cbiAgcmV0dXJuIHsgcmVnZXhwOiBuZXcgUmVnRXhwKHBhdHRlcm4sIHNlbnNpdGl2ZSA/IFwiXCIgOiBcImlcIiksIGtleXMgfTtcbn1cblxuLyoqXG4gKiBHZW5lcmF0ZSBhIGZsYXQgbGlzdCBvZiBzZXF1ZW5jZSB0b2tlbnMgZnJvbSB0aGUgZ2l2ZW4gdG9rZW5zLlxuICovXG5mdW5jdGlvbiBmbGF0dGVuKFxuICB0b2tlbnM6IHJlYWRvbmx5IFRva2VuW10sXG4gIGluZGV4OiBudW1iZXIsXG4gIHJlc3VsdDogRXhjbHVkZTxUb2tlbiwgR3JvdXA+W10sXG4gIGNhbGxiYWNrOiAocmVzdWx0OiBFeGNsdWRlPFRva2VuLCBHcm91cD5bXSkgPT4gdm9pZCxcbik6IHZvaWQge1xuICB3aGlsZSAoaW5kZXggPCB0b2tlbnMubGVuZ3RoKSB7XG4gICAgY29uc3QgdG9rZW4gPSB0b2tlbnNbaW5kZXgrK107XG5cbiAgICBpZiAodG9rZW4udHlwZSA9PT0gXCJncm91cFwiKSB7XG4gICAgICBjb25zdCBsZW4gPSByZXN1bHQubGVuZ3RoO1xuICAgICAgZmxhdHRlbih0b2tlbi50b2tlbnMsIDAsIHJlc3VsdCwgKHNlcSkgPT5cbiAgICAgICAgZmxhdHRlbih0b2tlbnMsIGluZGV4LCBzZXEsIGNhbGxiYWNrKSxcbiAgICAgICk7XG4gICAgICByZXN1bHQubGVuZ3RoID0gbGVuO1xuICAgICAgY29udGludWU7XG4gICAgfVxuXG4gICAgcmVzdWx0LnB1c2godG9rZW4pO1xuICB9XG5cbiAgY2FsbGJhY2socmVzdWx0KTtcbn1cblxuLyoqXG4gKiBUcmFuc2Zvcm0gYSBmbGF0IHNlcXVlbmNlIG9mIHRva2VucyBpbnRvIGEgcmVndWxhciBleHByZXNzaW9uLlxuICovXG5mdW5jdGlvbiB0b1JlZ0V4cFNvdXJjZShcbiAgdG9rZW5zOiBFeGNsdWRlPFRva2VuLCBHcm91cD5bXSxcbiAgZGVsaW1pdGVyOiBzdHJpbmcsXG4gIGtleXM6IEtleVtdLFxuICBvcmlnaW5hbFBhdGg6IHN0cmluZyB8IHVuZGVmaW5lZCxcbiAgdHJhaWxpbmc6IGJvb2xlYW4sXG4pOiBzdHJpbmcge1xuICBsZXQgcmVzdWx0ID0gXCJcIjtcbiAgbGV0IHByZWZpeCA9IFwiXCI7XG4gIGxldCBoYXNXaWxkY2FyZEFoZWFkID0gZmFsc2U7XG4gIGxldCBoYXNTZWdtZW50V2lsZGNhcmQgPSBmYWxzZTtcbiAgbGV0IHdpbGRjYXJkQmFja3RyYWNrID0gXCJcIjtcbiAgbGV0IGluZGV4ID0gMDtcblxuICBmdW5jdGlvbiBzZWVrV2lsZGNhcmQoaW5kZXg6IG51bWJlcikge1xuICAgIHdoaWxlIChpbmRleCA8IHRva2Vucy5sZW5ndGgpIHtcbiAgICAgIGNvbnN0IHRva2VuID0gdG9rZW5zW2luZGV4KytdO1xuICAgICAgaWYgKHRva2VuLnR5cGUgPT09IFwid2lsZGNhcmRcIikgcmV0dXJuIHRydWU7XG4gICAgfVxuICAgIHJldHVybiBmYWxzZTtcbiAgfVxuXG4gIGZ1bmN0aW9uIHRleHRSZW1haW5pbmcoaW5kZXg6IG51bWJlcikge1xuICAgIGxldCByZXN1bHQgPSBcIlwiO1xuICAgIHdoaWxlIChpbmRleCA8IHRva2Vucy5sZW5ndGgpIHtcbiAgICAgIGNvbnN0IHRva2VuID0gdG9rZW5zW2luZGV4KytdO1xuICAgICAgaWYgKHRva2VuLnR5cGUgIT09IFwidGV4dFwiKSByZXR1cm4gcmVzdWx0O1xuICAgICAgaWYgKHRva2VuLnZhbHVlLmluY2x1ZGVzKGRlbGltaXRlcikpIGJyZWFrO1xuICAgICAgcmVzdWx0ICs9IHRva2VuLnZhbHVlO1xuICAgIH1cbiAgfVxuXG4gIHdoaWxlIChpbmRleCA8IHRva2Vucy5sZW5ndGgpIHtcbiAgICBjb25zdCB0b2tlbiA9IHRva2Vuc1tpbmRleCsrXTtcblxuICAgIGlmICh0b2tlbi50eXBlID09PSBcInRleHRcIikge1xuICAgICAgY29uc3QgdmFsdWUgPSBlc2NhcGUodG9rZW4udmFsdWUpO1xuICAgICAgcmVzdWx0ICs9IHZhbHVlO1xuICAgICAgd2lsZGNhcmRCYWNrdHJhY2sgKz0gdmFsdWU7XG4gICAgICBwcmVmaXggKz0gdG9rZW4udmFsdWU7XG4gICAgICBpZiAodG9rZW4udmFsdWUuaW5jbHVkZXMoZGVsaW1pdGVyKSkgaGFzU2VnbWVudFdpbGRjYXJkID0gZmFsc2U7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG5cbiAgICBpZiAodG9rZW4udHlwZSA9PT0gXCJwYXJhbVwiIHx8IHRva2VuLnR5cGUgPT09IFwid2lsZGNhcmRcIikge1xuICAgICAgaWYgKHJlc3VsdCAmJiAhcHJlZml4KSB7XG4gICAgICAgIHRocm93IG5ldyBQYXRoRXJyb3IoXG4gICAgICAgICAgYE1pc3NpbmcgdGV4dCBiZWZvcmUgXCIke3Rva2VuLm5hbWV9XCIgJHt0b2tlbi50eXBlfWAsXG4gICAgICAgICAgb3JpZ2luYWxQYXRoLFxuICAgICAgICApO1xuICAgICAgfVxuXG4gICAgICBrZXlzLnB1c2godG9rZW4pO1xuXG4gICAgICBpZiAodG9rZW4udHlwZSA9PT0gXCJwYXJhbVwiKSB7XG4gICAgICAgIGlmIChoYXNTZWdtZW50V2lsZGNhcmQpIHtcbiAgICAgICAgICBjb25zdCB2YWx1ZSA9IG5lZ2F0ZShkZWxpbWl0ZXIsIHByZWZpeCk7XG4gICAgICAgICAgcmVzdWx0ICs9IGAoJHt2YWx1ZX0rP3wke3ZhbHVlfSoke2VzY2FwZShwcmVmaXgpfSlgO1xuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIGNvbnN0IHRleHQgPSB0ZXh0UmVtYWluaW5nKGluZGV4KTtcblxuICAgICAgICAgIGlmICh0ZXh0KSB7XG4gICAgICAgICAgICByZXN1bHQgKz0gYCg/PSgke25lZ2F0ZShkZWxpbWl0ZXIsIFwiXCIpfSs/KSR7ZXNjYXBlKHRleHQpfSkoPzpcXFxcJHtrZXlzLmxlbmd0aH0pYDtcbiAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgcmVzdWx0ICs9IGAoJHtuZWdhdGUoZGVsaW1pdGVyLCBcIlwiKX0rKWA7XG4gICAgICAgICAgfVxuICAgICAgICB9XG4gICAgICB9IGVsc2Uge1xuICAgICAgICAvLyBJZiB3ZSBoYWQgYSB3aWxkY2FyZCwgY2xvc2UgbG9va2FoZWFkIGFuZCByZXNldC5cbiAgICAgICAgaWYgKGhhc1dpbGRjYXJkQWhlYWQpIHJlc3VsdCArPSBgKSR7d2lsZGNhcmRCYWNrdHJhY2t9YDtcblxuICAgICAgICBoYXNXaWxkY2FyZEFoZWFkID0gc2Vla1dpbGRjYXJkKGluZGV4KTtcblxuICAgICAgICAvLyBMb2NrIGVhcmxpZXIgd2lsZGNhcmRzOyBsZWF2ZSB0aGUgbGFzdCBvbmUgZ3JlZWR5LlxuICAgICAgICByZXN1bHQgKz0gaGFzV2lsZGNhcmRBaGVhZCA/IFwiKD89KFteXSs/KVwiIDogXCIoW15dKylcIjtcblxuICAgICAgICBoYXNTZWdtZW50V2lsZGNhcmQgPSB0cnVlO1xuICAgICAgICB3aWxkY2FyZEJhY2t0cmFjayA9IFwiXCI7XG4gICAgICB9XG5cbiAgICAgIHdpbGRjYXJkQmFja3RyYWNrICs9IGAoPzpcXFxcJHtrZXlzLmxlbmd0aH0pYDtcbiAgICAgIHByZWZpeCA9IFwiXCI7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG5cbiAgICB0aHJvdyBuZXcgVHlwZUVycm9yKGBVbmtub3duIHRva2VuIHR5cGU6ICR7KHRva2VuIGFzIGFueSkudHlwZX1gKTtcbiAgfVxuXG4gIGlmICh0cmFpbGluZyAmJiAhcHJlZml4LmVuZHNXaXRoKGRlbGltaXRlcikpIHtcbiAgICByZXN1bHQgKz0gXCIoPzpcIiArIGVzY2FwZShkZWxpbWl0ZXIpICsgXCIkKT9cIjtcbiAgfVxuXG4gIHJldHVybiByZXN1bHQ7XG59XG5cbi8qKlxuICogQmxvY2sgYmFja3RyYWNraW5nIG9uIHByZXZpb3VzIHRleHQvZGVsaW1pdGVyLlxuICovXG5mdW5jdGlvbiBuZWdhdGUoYTogc3RyaW5nLCBiOiBzdHJpbmcpOiBzdHJpbmcge1xuICBpZiAoYi5sZW5ndGggPiBhLmxlbmd0aCkgcmV0dXJuIG5lZ2F0ZShiLCBhKTsgLy8gTG9uZ2VzdCBzdHJpbmcgZmlyc3QuXG5cbiAgaWYgKGEgPT09IGIpIGIgPSBcIlwiOyAvLyBDbGVhbmVyIHJlZ2V4IHN0cmluZ3MsIG5vIGR1cGxpY2F0aW9uLlxuICBpZiAoYi5sZW5ndGggPiAxKSByZXR1cm4gYCg/Oig/ISR7ZXNjYXBlKGEpfXwke2VzY2FwZShiKX0pW15dKWA7XG4gIGlmIChhLmxlbmd0aCA+IDEpIHJldHVybiBgKD86KD8hJHtlc2NhcGUoYSl9KVteJHtlc2NhcGUoYil9XSlgO1xuICByZXR1cm4gYFteJHtlc2NhcGUoYSArIGIpfV1gO1xufVxuXG4vKipcbiAqIFN0cmluZ2lmeSB0b2tlbiBkYXRhIGludG8gYSBwYXRoIHN0cmluZy5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHN0cmluZ2lmeShkYXRhOiBUb2tlbkRhdGEpOiBzdHJpbmcge1xuICBjb25zdCB7IHRva2VucyB9ID0gZGF0YTtcbiAgbGV0IGluZGV4ID0gMDtcbiAgbGV0IHZhbHVlID0gXCJcIjtcblxuICB3aGlsZSAoaW5kZXggPCB0b2tlbnMubGVuZ3RoKSB7XG4gICAgY29uc3QgdG9rZW4gPSB0b2tlbnNbaW5kZXgrK107XG5cbiAgICBpZiAodG9rZW4udHlwZSA9PT0gXCJ0ZXh0XCIpIHtcbiAgICAgIHZhbHVlICs9IGVzY2FwZVRleHQodG9rZW4udmFsdWUpO1xuICAgICAgY29udGludWU7XG4gICAgfVxuXG4gICAgaWYgKHRva2VuLnR5cGUgPT09IFwiZ3JvdXBcIikge1xuICAgICAgdmFsdWUgKz0gXCJ7XCIgKyBzdHJpbmdpZnkodG9rZW4pICsgXCJ9XCI7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG5cbiAgICBpZiAodG9rZW4udHlwZSA9PT0gXCJwYXJhbVwiKSB7XG4gICAgICB2YWx1ZSArPSBcIjpcIiArIHN0cmluZ2lmeU5hbWUodG9rZW4ubmFtZSwgdG9rZW5zLCBpbmRleCk7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG5cbiAgICBpZiAodG9rZW4udHlwZSA9PT0gXCJ3aWxkY2FyZFwiKSB7XG4gICAgICB2YWx1ZSArPSBcIipcIiArIHN0cmluZ2lmeU5hbWUodG9rZW4ubmFtZSwgdG9rZW5zLCBpbmRleCk7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG5cbiAgICB0aHJvdyBuZXcgVHlwZUVycm9yKGBVbmtub3duIHRva2VuIHR5cGU6ICR7KHRva2VuIGFzIGFueSkudHlwZX1gKTtcbiAgfVxuXG4gIHJldHVybiB2YWx1ZTtcbn1cblxuLyoqXG4gKiBXcmFwIGEgcGFyYW1ldGVyIG5hbWUgaW4gcXVvdGVzLCBlc2NhcGluZyBvbmx5IHRoZSBjaGFyYWN0ZXJzIHRoZSBwYXJzZXJcbiAqIHRyZWF0cyBzcGVjaWFsbHkgaW5zaWRlIGEgcXVvdGVkIG5hbWUgKGBcImAgYW5kIGBcXGApLiBgSlNPTi5zdHJpbmdpZnlgIGNhbid0XG4gKiBiZSB1c2VkIGhlcmUgYmVjYXVzZSBpdCBlbWl0cyBlc2NhcGVzIGxpa2UgYFxcbmAgdGhhdCB0aGUgcGFyc2VyIHJlYWRzIGJhY2sgYXNcbiAqIHRoZSBsaXRlcmFsIGNoYXJhY3RlciBgbmAsIHNvIG5hbWVzIHdpdGggY29udHJvbCBjaGFyYWN0ZXJzIHdvdWxkbid0IHN1cnZpdmVcbiAqIGEgYHBhcnNlYCAtPiBgc3RyaW5naWZ5YCAtPiBgcGFyc2VgIHJvdW5kIHRyaXAuXG4gKi9cbmZ1bmN0aW9uIHF1b3RlTmFtZShuYW1lOiBzdHJpbmcpOiBzdHJpbmcge1xuICByZXR1cm4gYFwiJHtuYW1lLnJlcGxhY2UoL1tcIlxcXFxdL2csIFwiXFxcXCQmXCIpfVwiYDtcbn1cblxuLyoqXG4gKiBTdHJpbmdpZnkgYSBwYXJhbWV0ZXIgbmFtZSwgZXNjYXBpbmcgd2hlbiBpdCBjYW5ub3QgYmUgZW1pdHRlZCBkaXJlY3RseS5cbiAqL1xuZnVuY3Rpb24gc3RyaW5naWZ5TmFtZShcbiAgbmFtZTogc3RyaW5nLFxuICB0b2tlbnM6IHJlYWRvbmx5IFRva2VuW10sXG4gIGluZGV4OiBudW1iZXIsXG4pOiBzdHJpbmcge1xuICBpZiAoIUlELnRlc3QobmFtZSkpIHJldHVybiBxdW90ZU5hbWUobmFtZSk7XG5cbiAgd2hpbGUgKGluZGV4IDwgdG9rZW5zLmxlbmd0aCkge1xuICAgIGNvbnN0IHRva2VuID0gdG9rZW5zW2luZGV4KytdO1xuICAgIGlmICh0b2tlbi50eXBlID09PSBcInRleHRcIikge1xuICAgICAgaWYgKCF0b2tlbi52YWx1ZSkgY29udGludWU7XG5cbiAgICAgIC8vIERlc3RydWN0dXJpbmcgcmVhZHMgdGhlIGZpcnN0ICpjb2RlIHBvaW50KiwgbWF0Y2hpbmcgYHBhcnNlYCwgd2hpY2hcbiAgICAgIC8vIGl0ZXJhdGVzIHRoZSBwYXRoIHdpdGggYFsuLi5zdHJdYC4gSW5kZXhpbmcgd2l0aCBgWzBdYCB3b3VsZCByZWFkIG9ubHkgdGhlXG4gICAgICAvLyBsZWFkaW5nIHN1cnJvZ2F0ZSBvZiBhbiBhc3RyYWwgY2hhcmFjdGVyLCBtaXNzaW5nIHRoYXQgdGhlIHBhcnNlciB0cmVhdHNcbiAgICAgIC8vIHRoZSB3aG9sZSBjaGFyYWN0ZXIgYXMgYElEX0NvbnRpbnVlYCBhbmQgYWJzb3JicyBpdCBpbnRvIHRoZSBuYW1lLlxuICAgICAgY29uc3QgW2ZpcnN0XSA9IHRva2VuLnZhbHVlO1xuICAgICAgaWYgKElEX0NPTlRJTlVFLnRlc3QoZmlyc3QpKSByZXR1cm4gcXVvdGVOYW1lKG5hbWUpO1xuICAgIH1cblxuICAgIGJyZWFrO1xuICB9XG5cbiAgcmV0dXJuIG5hbWU7XG59XG4iLCIvKiBlc2xpbnQtZGlzYWJsZVxuICAgIEB0eXBlc2NyaXB0LWVzbGludC9uby1uYW1lc3BhY2UsXG4gKi9cblxuaW1wb3J0IHtcbiAgICB0eXBlIEVuY29kZSBhcyBwMnJFbmNvZGUsXG4gICAgdHlwZSBEZWNvZGUgYXMgcDJyRGVjb2RlLFxuICAgIHR5cGUgUGFyc2VPcHRpb25zIGFzIHAyclBhcnNlT3B0aW9ucyxcbiAgICB0eXBlIFBhdGhUb1JlZ2V4cE9wdGlvbnMgYXMgcDJyUGF0aFRvUmVnZXhwT3B0aW9ucyxcbiAgICB0eXBlIE1hdGNoT3B0aW9ucyBhcyBwMnJNYXRjaE9wdGlvbnMsXG4gICAgdHlwZSBDb21waWxlT3B0aW9ucyBhcyBwMnJDb21waWxlT3B0aW9ucyxcbiAgICB0eXBlIFBhcmFtRGF0YSBhcyBwMnJQYXJhbURhdGEsXG4gICAgdHlwZSBQYXRoRnVuY3Rpb24gYXMgcDJyUGF0aEZ1bmN0aW9uLFxuICAgIHR5cGUgTWF0Y2hSZXN1bHQgYXMgcDJyTWF0Y2hSZXN1bHQsXG4gICAgdHlwZSBNYXRjaCBhcyBwMnJNYXRjaCxcbiAgICB0eXBlIE1hdGNoRnVuY3Rpb24gYXMgcDJyTWF0Y2hGdW5jdGlvbixcbiAgICB0eXBlIEtleSBhcyBwMnJLZXksXG4gICAgdHlwZSBUb2tlbiBhcyBwMnJUb2tlbixcbiAgICB0eXBlIFBhdGggYXMgcDJyUGF0aCxcbiAgICB0eXBlIFRva2VuRGF0YSBhcyBwMnJUb2tlbkRhdGEsXG4gICAgUGF0aEVycm9yIGFzIHAyclBhdGhFcnJvcixcbiAgICBwYXJzZSxcbiAgICBjb21waWxlLFxuICAgIG1hdGNoLFxuICAgIHN0cmluZ2lmeSxcbiAgICBwYXRoVG9SZWdleHAsXG59IGZyb20gJ3BhdGgtdG8tcmVnZXhwJztcblxuZGVjbGFyZSBuYW1lc3BhY2UgcGF0aDJyZWdleHAge1xuICAgIGV4cG9ydCB0eXBlIEVuY29kZSA9IHAyckVuY29kZTtcbiAgICBleHBvcnQgdHlwZSBEZWNvZGUgPSBwMnJEZWNvZGU7XG4gICAgZXhwb3J0IHR5cGUgUGFyc2VPcHRpb25zID0gcDJyUGFyc2VPcHRpb25zO1xuICAgIGV4cG9ydCB0eXBlIFBhdGhUb1JlZ2V4cE9wdGlvbnMgPSBwMnJQYXRoVG9SZWdleHBPcHRpb25zO1xuICAgIGV4cG9ydCB0eXBlIE1hdGNoT3B0aW9ucyA9IHAyck1hdGNoT3B0aW9ucztcbiAgICBleHBvcnQgdHlwZSBDb21waWxlT3B0aW9ucyA9IHAyckNvbXBpbGVPcHRpb25zO1xuICAgIGV4cG9ydCB0eXBlIFRva2VuRGF0YSA9IHAyclRva2VuRGF0YTtcbiAgICBleHBvcnQgdHlwZSBQYXJhbURhdGEgPSBwMnJQYXJhbURhdGE7XG4gICAgZXhwb3J0IHR5cGUgUGF0aEZ1bmN0aW9uPFAgZXh0ZW5kcyBQYXJhbURhdGE+ID0gcDJyUGF0aEZ1bmN0aW9uPFA+O1xuICAgIGV4cG9ydCB0eXBlIE1hdGNoUmVzdWx0PFAgZXh0ZW5kcyBQYXJhbURhdGE+ID0gcDJyTWF0Y2hSZXN1bHQ8UD47XG4gICAgZXhwb3J0IHR5cGUgTWF0Y2g8UCBleHRlbmRzIFBhcmFtRGF0YT4gPSBwMnJNYXRjaDxQPjtcbiAgICBleHBvcnQgdHlwZSBNYXRjaEZ1bmN0aW9uPFAgZXh0ZW5kcyBQYXJhbURhdGE+ID0gcDJyTWF0Y2hGdW5jdGlvbjxQPjtcbiAgICBleHBvcnQgdHlwZSBLZXkgPSBwMnJLZXk7XG4gICAgZXhwb3J0IHR5cGUgVG9rZW4gPSBwMnJUb2tlbjtcbiAgICBleHBvcnQgdHlwZSBQYXRoID0gcDJyUGF0aDtcbn1cblxuY29uc3QgcGF0aDJyZWdleHAgPSB7XG4gICAgUGF0aEVycm9yOiBwMnJQYXRoRXJyb3IsXG4gICAgcGFyc2UsXG4gICAgY29tcGlsZSxcbiAgICBtYXRjaCxcbiAgICBzdHJpbmdpZnksXG4gICAgcGF0aFRvUmVnZXhwLFxufTtcblxuZXhwb3J0IHsgcGF0aDJyZWdleHAgfTtcbiJdLCJuYW1lcyI6WyJwMnJQYXRoRXJyb3IiXSwibWFwcGluZ3MiOiI7Ozs7O0FBQUEsTUFBTSxpQkFBaUIsR0FBRyxHQUFHO0FBQzdCLE1BQU0sVUFBVSxHQUFHLENBQUMsS0FBYSxLQUFLLEtBQUs7QUFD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LENBQUEsQ0FBRSxDQUFDO0lBQ25FO0FBRUEsSUFBQSxPQUFPLEtBQUs7QUFDZDtBQUVBOzs7Ozs7QUFNRztBQUNILFNBQVMsU0FBUyxDQUFDLElBQVksRUFBQTtJQUM3QixPQUFPLENBQUEsQ0FBQSxFQUFJLElBQUksQ0FBQyxPQUFPLENBQUMsUUFBUSxFQUFFLE1BQU0sQ0FBQyxDQUFBLENBQUEsQ0FBRztBQUM5QztBQUVBOztBQUVHO0FBQ0gsU0FBUyxhQUFhLENBQ3BCLElBQVksRUFDWixNQUF3QixFQUN4QixLQUFhLEVBQUE7QUFFYixJQUFBLElBQUksQ0FBQyxFQUFFLENBQUMsSUFBSSxDQUFDLElBQUksQ0FBQztBQUFFLFFBQUEsT0FBTyxTQUFTLENBQUMsSUFBSSxDQUFDO0FBRTFDLElBQUEsT0FBTyxLQUFLLEdBQUcsTUFBTSxDQUFDLE1BQU0sRUFBRTtBQUM1QixRQUFBLE1BQU0sS0FBSyxHQUFHLE1BQU0sQ0FBQyxLQUFLLEVBQUUsQ0FBQztBQUM3QixRQUFBLElBQUksS0FBSyxDQUFDLElBQUksS0FBSyxNQUFNLEVBQUU7WUFDekIsSUFBSSxDQUFDLEtBQUssQ0FBQyxLQUFLO2dCQUFFOzs7OztBQU1sQixZQUFBLE1BQU0sQ0FBQyxLQUFLLENBQUMsR0FBRyxLQUFLLENBQUMsS0FBSztBQUMzQixZQUFBLElBQUksV0FBVyxDQUFDLElBQUksQ0FBQyxLQUFLLENBQUM7QUFBRSxnQkFBQSxPQUFPLFNBQVMsQ0FBQyxJQUFJLENBQUM7UUFDckQ7UUFFQTtJQUNGO0FBRUEsSUFBQSxPQUFPLElBQUk7QUFDYjs7QUNoc0JBOztBQUVHO0FBNENILE1BQU0sV0FBVyxHQUFHO0FBQ2hCLElBQUEsU0FBUyxFQUFFQSxTQUFZO0lBQ3ZCLEtBQUs7SUFDTCxPQUFPO0lBQ1AsS0FBSztJQUNMLFNBQVM7SUFDVCxZQUFZOzs7IiwieF9nb29nbGVfaWdub3JlTGlzdCI6WzBdLCJzb3VyY2VSb290IjoiY2RwOi8vL0BjZHAvZXh0ZW5zaW9uLXBhdGgycmVnZXhwLyJ9