/* Replaces Collabora's welcome / "Explore the new" dialog script. The dialog only appears after this script asks the viewer
   to show it, so doing nothing here keeps it away (Collabora's own switch for it, home_mode, also caps the server at 10
   documents and 20 connections, which we do not want). It tells the viewer the dialog is closed. */
window.onload = function () {
	if (window.parent !== window.self) {
		window.parent.postMessage('{"MessageId":"welcome-close"}', window.origin);
	}
};
