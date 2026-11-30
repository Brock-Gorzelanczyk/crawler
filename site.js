"use strict";
// Shared by every page (index.html, terms.html, privacy.html). Loaded before anything else on the page.

// never run inside someone else's frame (clickjacking): GitHub Pages cannot send a frame-ancestors header
if (window.top !== window.self) { try { window.top.location = window.location.href; } catch (e) { document.documentElement.innerHTML = ""; } }

// The one place for the contact address the pages show (Terms, Privacy, the footer).
// TODO before launch: switch to a business address once there's a domain.
const CONTACT_EMAIL = "crawlerapp.contact@gmail.com";

document.querySelectorAll("[data-contact-email]").forEach(a => { a.href = "mailto:" + CONTACT_EMAIL; a.textContent = CONTACT_EMAIL; });
document.querySelectorAll("[data-year]").forEach(el => { el.textContent = String(new Date().getFullYear()); });
