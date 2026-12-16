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

    /**
     * Whether the App's Live keys (API and MCP) work, from /api/sandbox/status (the App's plan and trial, also when
     * read from its Sandbox). Same rule as the API (PlaygroundPlanGate): 'paid'; 'trial' while the 7-day trial is open
     * (not locked, end date still ahead); otherwise 'needs-plan' (trial over: Upgrade to use Live).
     * An older App, made before the 7-day trial began, counts as 'paid': the status says isTrial false for it (and it
     * is not a sign-up sandbox without an App, preLive).
     */
    function liveKeys(status, nowMs) {
        if (!status) return 'needs-plan';
        if (status.subscriptionStatus === 'paid') return 'paid';
        if (status.isTrial === false && !status.preLive) return 'paid';
        var end = status.trialEndsAtUtc ? Date.parse(status.trialEndsAtUtc) : NaN;
        var now = typeof nowMs === 'number' ? nowMs : Date.now();
        return status.subscriptionStatus === 'trial' && !status.locked && end > now ? 'trial' : 'needs-plan';
    }

    window.PlaygroundBase = {
        base: base,
        withBase: withBase,
        apiUrl: apiUrl,
        liveKeys: liveKeys
    };
})();
