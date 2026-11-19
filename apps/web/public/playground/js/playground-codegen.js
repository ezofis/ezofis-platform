/**
 * API Playground: ready-to-copy code for one API call, in curl, JavaScript, Python and C#.
 * The key is never put in the code: it is read from the EZOFIS_API_KEY environment variable
 * (curl uses $EZOFIS_API_KEY), so code copied from here can be shared safely.
 *
 * call = { method, url (absolute), json (string or null), form: [{ name, value } | { name, file }] or null }
 */
(function () {
    function shellQuote(value) {
        return "'" + String(value).replace(/'/g, "'\\''") + "'";
    }
    function jsString(value) {
        return JSON.stringify(String(value));
    }
    function pyString(value) {
        return JSON.stringify(String(value));
    }
    function csString(value) {
        return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    }
    function indentJson(json, spaces) {
        const pad = ' '.repeat(spaces);
        return json.split('\n').map(function (line, i) { return i === 0 ? line : pad + line; }).join('\n');
    }

    function curl(call) {
        const lines = ['curl -X ' + call.method + ' ' + shellQuote(call.url), '  -H "X-API-Key: $EZOFIS_API_KEY"'];
        if (call.json) {
            lines.push('  -H "Content-Type: application/json"');
            lines.push('  -d ' + shellQuote(call.json));
        }
        (call.form || []).forEach(function (f) {
            lines.push('  -F ' + shellQuote(f.name + '=' + (f.file ? '@' + f.file : f.value)));
        });
        return lines.join(' \\\n');
    }

    function javascript(call) {
        const hasForm = !!(call.form && call.form.length);
        const out = ['// Node 18+ (server side only: never put an API key in a web page).'];
        if (hasForm) {
            out.push('import { openAsBlob } from "node:fs";', '', 'const form = new FormData();');
            call.form.forEach(function (f) {
                out.push(f.file
                    ? 'form.append(' + jsString(f.name) + ', await openAsBlob(' + jsString(f.file) + '), ' + jsString(f.file) + ');'
                    : 'form.append(' + jsString(f.name) + ', ' + jsString(f.value) + ');');
            });
            out.push('');
        }
        out.push('const res = await fetch(' + jsString(call.url) + ', {', '  method: ' + jsString(call.method) + ',');
        if (call.json) {
            out.push('  headers: { "X-API-Key": process.env.EZOFIS_API_KEY, "Content-Type": "application/json" },');
            out.push('  body: JSON.stringify(' + indentJson(call.json, 2) + ')');
        } else if (hasForm) {
            out.push('  headers: { "X-API-Key": process.env.EZOFIS_API_KEY },', '  body: form');
        } else {
            out.push('  headers: { "X-API-Key": process.env.EZOFIS_API_KEY }');
        }
        out.push('});', 'console.log(res.status, await res.json());');
        return out.join('\n');
    }

    function python(call) {
        const out = ['import os', 'import requests', '', 'res = requests.request(', '    ' + pyString(call.method) + ',', '    ' + pyString(call.url) + ',', '    headers={"X-API-Key": os.environ["EZOFIS_API_KEY"]},'];
        if (call.json) {
            out.push('    json=' + indentJson(call.json
                .replace(/\btrue\b/g, 'True').replace(/\bfalse\b/g, 'False').replace(/\bnull\b/g, 'None'), 4) + ',');
        }
        const files = (call.form || []).filter(function (f) { return f.file; });
        const data = (call.form || []).filter(function (f) { return !f.file; });
        if (data.length) out.push('    data={' + data.map(function (f) { return pyString(f.name) + ': ' + pyString(f.value); }).join(', ') + '},');
        if (files.length) out.push('    files={' + files.map(function (f) { return pyString(f.name) + ': open(' + pyString(f.file) + ', "rb")'; }).join(', ') + '},');
        out.push(')', 'print(res.status_code, res.json())');
        return out.join('\n');
    }

    function csharp(call) {
        const out = [
            'using var http = new HttpClient();',
            'http.DefaultRequestHeaders.Add("X-API-Key", Environment.GetEnvironmentVariable("EZOFIS_API_KEY"));',
            '',
            'var request = new HttpRequestMessage(new HttpMethod(' + csString(call.method) + '), ' + csString(call.url) + ');'
        ];
        if (call.json) {
            out.push('request.Content = new StringContent(', '    """', call.json.split('\n').map(function (l) { return '    ' + l; }).join('\n'), '    """,', '    System.Text.Encoding.UTF8, "application/json");');
        } else if (call.form && call.form.length) {
            out.push('var form = new MultipartFormDataContent();');
            call.form.forEach(function (f) {
                out.push(f.file
                    ? 'form.Add(new StreamContent(File.OpenRead(' + csString(f.file) + ')), ' + csString(f.name) + ', ' + csString(f.file) + ');'
                    : 'form.Add(new StringContent(' + csString(f.value) + '), ' + csString(f.name) + ');');
            });
            out.push('request.Content = form;');
        }
        out.push('', 'var response = await http.SendAsync(request);', 'Console.WriteLine($"{(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");');
        return out.join('\n');
    }

    window.PlaygroundCodegen = {
        languages: [
            { id: 'curl', label: 'curl', build: curl },
            { id: 'js', label: 'JavaScript', build: javascript },
            { id: 'python', label: 'Python', build: python },
            { id: 'csharp', label: 'C#', build: csharp }
        ]
    };
})();
