// Tailwind for the V6 API Playground (public/playground: plain static HTML/JS).
// The pages used the Tailwind Play CDN (cdn.tailwindcss.com, v3.4.17), which builds the CSS in the browser.
// In Safari/WebKit it skipped the classes on elements parsed before the first <script> in <body>,
// which broke the layout. So the CSS is now built ahead of time with the same Tailwind version and
// default theme: run `npm run playground:css` after changing classes in public/playground.
/** @type {import('tailwindcss').Config} */
module.exports = {
  content: {
    files: ['../../public/playground/**/*.{html,js}'],
    relative: true,
  },
  plugins: [],
  theme: { extend: {} },
}
