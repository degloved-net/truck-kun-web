mergeInto(LibraryManager.library, {
	$sync: { busy: false, again: false, run: function () {
		if (sync.busy) { sync.again = true; return; }
		sync.busy = true;
		FS.syncfs(false, function (err) {
			sync.busy = false;
			if (err) console.error('could not store saves:', err);
			if (sync.again) { sync.again = false; sync.run(); }
		});
	} },

	SyncFiles__deps: ['$sync'],
	SyncFiles: function () { sync.run(); },

	ConfineCursor: function (confine) { window.confineCursor(!!confine); }
});
