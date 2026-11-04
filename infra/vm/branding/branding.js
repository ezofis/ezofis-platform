/* EZOFIS branding for the viewer. Caddy serves this file in place of Collabora's own branding.js (see Caddyfile).
   It keeps the parts of the original that the page needs (menuItems and the Alt+Shift underline), swaps the logo for the
   EZOFIS mark, and removes the product name tooltip and the link to the Collabora site. */
var brandProductName = 'EZOFIS';
var brandProductURL = '';
var brandProductFAQURL = '';
var menuItems;
(function () {
	// A stylesheet file, because Collabora's security policy blocks inline styles.
	var link = document.createElement('link');
	link.rel = 'stylesheet';
	link.href = 'ezofis-brand.css';
	document.head.appendChild(link);
})();
window.onload = function () {
	function setLogo() {
		var logo = document.querySelector('#document-header > a');
		if (!logo) { setTimeout(setLogo, 250); return; }
		logo.removeAttribute('data-cooltip');
		logo.removeAttribute('title');
		logo.removeAttribute('href');
		menuItems = document.querySelectorAll('#main-menu > li > a');
	}
	setLogo();
};
document.onkeyup = function (e) {
	if (e.altKey && e.shiftKey && menuItems) {
		menuItems.forEach(function (m) { m.style.setProperty('text-decoration', 'underline', 'important'); });
	}
};
