/**
 * Base path helper: the pages live under /playground/ on the EZOFIS site (older hosts used /V6Playground).
 */
(function () {
    function detectBase() {
        var path = window.location.pathname || '/';
        var m = path.match(/^(.*?\/(?:V6Playground|v6playground|playground))(?=\/|$)/i);
        if (m) return m[1];
        // When opened as site root, no prefix
        return '';
    }

    var base = detectBase();

    function withBase(path) {
        if (!path) return base || '/';
        if (/^https?:\/\//i.test(path)) return path;
        if (path.charAt(0) !== '/') path = '/' + path;
        return base + path;
    }

    function apiUrl(path) {
        // API calls go to the site root (/api/...), not under the playground folder.
        if (/^https?:\/\//i.test(path)) return path;
        return window.location.origin + (path.charAt(0) === '/' ? path : '/' + path);
    }

    window.PlaygroundBase = {
        base: base,
        withBase: withBase,
        apiUrl: apiUrl
    };
})();
