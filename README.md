# Atmore Operations

The internal operations app for Atmore Properties: properties and deal pipeline, rent roll, rental profit and loss, transactions, contractors, spend log, team time off, reports, tax binder, and the Secretary page that lists what is out of date.

It is built with React and Babel running directly in the browser. There is no build step: the files in this repository are exactly what GitHub Pages serves.

## How it is laid out

- **index.html** is the app. It holds the styles and loads every script below, in order. GitHub Pages serves it at the main address.
- **app.jsx** is the shell: the top menu, page routing and the menu counts.
- **store.jsx** holds all data, status codes, field definitions, the data checks and saving. **seed.js** is starter data for a brand-new install.
- **ui.jsx** has the shared building blocks (cards, buttons, tags, dialogs).
- **screens/** has one file per page: dashboard, secretary, calendar, properties, rent roll, rental profit and loss, transactions, settings and the rest.
- **sync.jsx** and **sharepoint.jsx** keep the data in step with the SharePoint lists. **sync-health.jsx** checks that everything saved. **presence.jsx** stops two people editing the same record at once.
- **lib/xlsx.js** reads and writes spreadsheets.
- **Apps Script Bridge.gs** is the optional Google Sheets backend.

Each file shares what other files need by adding it to `window`, so the order of the script lines in `index.html` matters.

## Making a change

1. Edit the file that needs to change.
2. In `index.html`, change the version tag on every script line (for example `?v=20261129b`) to a new one: the date followed by a letter. Without this, browsers keep loading the old copies.
3. Commit both files to the `main` branch. GitHub Pages updates the live app within a minute or two.

Page files belong in `screens/`. Do not put copies of them in the top folder: the app only loads the ones in `screens/`.

## Where the data lives

Records sync to SharePoint lists. Each computer also keeps a local copy in the browser, so the app keeps working offline and catches up when it reconnects.
