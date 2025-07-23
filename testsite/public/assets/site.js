// Shared helpers for the Kee test site. Accounts live in this origin's localStorage, so the pages
// behave like real sites without a backend. Every function here is synchronous.
(function () {
    var KEY = "testsite.accounts.v1";

    // The seeded accounts. Passwords are invented and only exist for this test site.
    //  - alice: the account the login, two-step and form-filling scenarios use.
    //  - carol: signed in on change-password.html (its password is changed there).
    //  - dave:  the password was "changed elsewhere": the stored password is the new one, so the
    //           old password that Kee may still hold for it fails (change-password.html?variant=elsewhere).
    var SEED = [
        { username: "alice", email: "alice@example.test", fullName: "Alice Example", password: "alice-pass-1" },
        { username: "carol", email: "carol@example.test", fullName: "Carol Example", password: "carol-old-pass" },
        { username: "dave", email: "dave@example.test", fullName: "Dave Example", password: "dave-new-pass" }
    ];

    var memory = null; // used only when localStorage is unavailable (private windows, blocked storage)

    function seeded() {
        return SEED.map(function (a) {
            return { username: a.username, email: a.email, fullName: a.fullName, password: a.password };
        });
    }

    function read() {
        try {
            var raw = window.localStorage.getItem(KEY);
            if (raw) return JSON.parse(raw);
        } catch (e) {
            // fall through to the in-memory copy
        }
        if (memory) return memory;
        return seeded();
    }

    function write(accounts) {
        memory = accounts;
        try {
            window.localStorage.setItem(KEY, JSON.stringify(accounts));
        } catch (e) {
            // in-memory copy is used instead
        }
    }

    function sameText(a, b) {
        return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
    }

    var TestSite = {
        accounts: function () {
            // Storing on every read also stores the seed the first time, so other pages see the same data.
            var accounts = read();
            write(accounts);
            return accounts;
        },
        // Finds an account by username or e-mail (case-insensitive).
        findAccount: function (identifier) {
            var accounts = TestSite.accounts();
            for (var i = 0; i < accounts.length; i++) {
                if (sameText(accounts[i].username, identifier) || sameText(accounts[i].email, identifier)) {
                    return accounts[i];
                }
            }
            return null;
        },
        // The account when identifier and password match, otherwise null.
        checkLogin: function (identifier, password) {
            var account = TestSite.findAccount(identifier);
            return account && account.password === password ? account : null;
        },
        setPassword: function (username, password) {
            var accounts = TestSite.accounts();
            for (var i = 0; i < accounts.length; i++) {
                if (accounts[i].username === username) accounts[i].password = password;
            }
            write(accounts);
        },
        addAccount: function (account) {
            var accounts = TestSite.accounts();
            accounts.push(account);
            write(accounts);
            return account;
        },
        reset: function () {
            memory = null;
            try {
                window.localStorage.removeItem(KEY);
            } catch (e) {
                // nothing stored
            }
        },
        // Shows (or hides, with no message) an error paragraph with id "error" on the page.
        showError: function (message) {
            var el = document.getElementById("error");
            if (!el) return;
            el.textContent = message || "";
            el.hidden = !message;
        },
        welcome: function (account) {
            window.location.assign("welcome.html?user=" + encodeURIComponent(account.username));
        }
    };

    window.TestSite = TestSite;
})();
