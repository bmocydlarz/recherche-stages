"""Cherche des stages sur LinkedIn et Indeed et met à jour donnees/offres.json.

Villes et domaines se règlent dans recherche.json.

    python scraper/scraper.py            recherche complète
    python scraper/scraper.py --essai    deux recherches, sans rien enregistrer
"""
import json
import logging
import re
import sys
import time
import unicodedata
from datetime import date, timedelta
from pathlib import Path

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
log = logging.getLogger("scraper")

DOSSIER = Path(__file__).parent
FICHIER = DOSSIER.parent / "donnees" / "offres.json"
KM_PAR_MILE = 1.609  # JobSpy attend des miles
JOURS_CONSERVES = 7  # une offre non revue depuis ce délai est retirée
# Le filtre « internship » de JobSpy laisse passer des emplois : on vérifie le titre.
STAGE = re.compile(r"\b(stages?|stagiaires?|interns?|internships?|pfe)\b|fin d.[ée]tudes", re.IGNORECASE)
COMMUNES = "https://geo.api.gouv.fr/communes?fields=nom,region,centre,population"
REGIONS = {  # codes utilisés par Indeed
    "ara": "auvergne rhone alpes", "bfc": "bourgogne franche comte", "bre": "bretagne",
    "cvl": "centre val de loire", "cor": "corse", "ges": "grand est", "hdf": "hauts de france",
    "idf": "ile de france", "nor": "normandie", "naq": "nouvelle aquitaine", "occ": "occitanie",
    "pdl": "pays de la loire", "pac": "provence alpes cote d azur",
}


def texte(valeur) -> str:
    t = "" if valeur is None else str(valeur).strip()
    return "" if t.lower() in ("nan", "none", "nat") else t


def cle(nom: str) -> str:
    sans_accents = unicodedata.normalize("NFD", nom.replace("œ", "oe").replace("Œ", "Oe"))
    sans_accents = "".join(c for c in sans_accents if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9]+", " ", sans_accents).strip()


def charger_communes() -> dict:
    """{(commune, région): (lat, lon)}, la plus peuplée en cas d'homonymes."""
    try:
        import requests  # installé avec JobSpy

        reponse = requests.get(COMMUNES, timeout=60)
        reponse.raise_for_status()
        communes = reponse.json()
    except Exception as e:
        log.warning(f"Communes indisponibles, les offres seront placées sur la ville cherchée : {e}")
        return {}
    index = {}
    for c in sorted(communes, key=lambda c: c.get("population") or 0):
        if c.get("centre") and c.get("region"):
            lon, lat = c["centre"]["coordinates"]
            index[cle(c["nom"]), cle(c["region"]["nom"])] = (lat, lon)
    return index


def situer(lieu: str, zone: dict, communes: dict) -> tuple[float, float]:
    """Position de la commune de l'offre, ou à défaut celle de la ville cherchée."""
    morceaux = [cle(m) for m in lieu.split(",")]
    ville = re.sub(r" \d+(er?|e|eme)?( arrondissement)?$", "", morceaux[0]) if morceaux else ""
    region = REGIONS.get(morceaux[1], morceaux[1]) if len(morceaux) > 1 else cle(zone["region"])
    return communes.get((ville, region), (zone["lat"], zone["lon"]))


def chercher(recherche: dict, communes: dict, scrape_jobs, attendre=time.sleep) -> tuple[dict, int]:
    """Renvoie {url: offre} et le nombre de résultats reçus avant filtrage."""
    offres, recus = {}, 0
    aujourdhui = date.today().isoformat()
    for zone in recherche["zones"]:
        for domaine in recherche["domaines"]:
            log.info(f"{domaine['nom']} à {zone['ville']}")
            try:
                resultats = scrape_jobs(
                    site_name=["linkedin", "indeed"],
                    search_term=f"stage {domaine['recherche']}",
                    # Sans la région, « Saint-Étienne » peut renvoyer des offres à Bayonne.
                    location=f"{zone['ville']}, {zone['region']}, France",
                    distance=max(1, round(zone["rayon"] / KM_PAR_MILE)),
                    results_wanted=10,
                    hours_old=336,
                    country_indeed="france",
                )
                lignes = [] if resultats is None else resultats.to_dict(orient="records")
                recus += len(lignes)
                gardees = 0
                for ligne in lignes:
                    url, titre = texte(ligne.get("job_url")), texte(ligne.get("title"))
                    if not url.startswith("https://") or not STAGE.search(titre):
                        continue
                    gardees += 1
                    if url in offres:
                        if domaine["nom"] not in offres[url]["domaines"]:
                            offres[url]["domaines"].append(domaine["nom"])
                        continue
                    lieu = texte(ligne.get("location"))
                    lat, lon = situer(lieu, zone, communes)
                    # Pas de description : elle peut contenir les coordonnées d'un recruteur.
                    offres[url] = {
                        "titre": titre,
                        "entreprise": texte(ligne.get("company")),
                        "lieu": lieu.split(",")[0].strip() or zone["ville"],
                        "lat": round(lat, 4),
                        "lon": round(lon, 4),
                        "domaines": [domaine["nom"]],
                        "source": texte(ligne.get("site")),
                        "date": texte(ligne.get("date_posted"))[:10],
                        "url": url,
                        "vu": aujourdhui,
                    }
                log.info(f"  {gardees} stages sur {len(lignes)} résultats")
            except Exception as e:
                log.warning(f"  Recherche en échec : {e}")
            attendre(recherche["pause"])
    return offres, recus


def fusionner(nouvelles: dict, anciennes: list[dict]) -> list[dict]:
    """Garde les offres vues récemment, au cas où un site bloque une partie des recherches."""
    limite = (date.today() - timedelta(days=JOURS_CONSERVES)).isoformat()
    toutes = {o["url"]: o for o in anciennes if o.get("vu", "") >= limite}
    toutes.update(nouvelles)
    return sorted(toutes.values(), key=lambda o: (o["date"], o["url"]), reverse=True)


def main() -> int:
    from jobspy import scrape_jobs

    recherche = json.loads((DOSSIER / "recherche.json").read_text(encoding="utf-8"))
    communes = charger_communes()
    if "--essai" in sys.argv:
        recherche["zones"], recherche["domaines"] = recherche["zones"][1:2], recherche["domaines"][:2]
        offres, _ = chercher(recherche, communes, scrape_jobs, attendre=lambda s: None)
        print(json.dumps(list(offres.values()), ensure_ascii=False, indent=1))
        return 0

    nouvelles, recus = chercher(recherche, communes, scrape_jobs)
    if not recus:
        log.error("Aucun résultat reçu, sans doute un blocage. La liste n'est pas modifiée.")
        return 1
    anciennes = json.loads(FICHIER.read_text(encoding="utf-8"))["offres"]
    offres = fusionner(nouvelles, anciennes)
    lignes = ",\n".join(json.dumps(o, ensure_ascii=False) for o in offres)
    maj = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    FICHIER.write_text(f'{{"maj": "{maj}", "offres": [\n{lignes}\n]}}\n', encoding="utf-8")
    log.info(f"{len(offres)} offres publiées, dont {len(nouvelles)} vues aujourd'hui.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
