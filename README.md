# Stages en France

Des offres de stage LinkedIn et Indeed sur une carte. Gratuit, sans compte et sans serveur.

- **Site** : `index.html`, `style.css` et `app.js`. Les zones, offres gardées, profil et lettres restent dans le navigateur du visiteur.
- **Recherche** : `scraper/scraper.py`, lancé chaque matin par GitHub Actions, met à jour `donnees/offres.json`.
- **Villes et domaines cherchés** : `scraper/recherche.json`.

Aucun secret ni base de données n'est nécessaire.

## Lancer une recherche

Onglet Actions > Site et recherche > Run workflow.

## Essayer en local

```bash
python3.11 -m venv .venv && .venv/bin/pip install -r requirements.txt
```

```bash
.venv/bin/python scraper/scraper.py --essai
```

```bash
python3 -m http.server 8000
```

Police Figtree sous licence SIL OFL (`fonts/OFL.txt`).
