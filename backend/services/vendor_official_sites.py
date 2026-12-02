from __future__ import annotations


# source_1/source_2 in verified_sources_registry are competitor comparison sites,
# so listing enrichment must use this separately curated official-domain list.
OFFICIAL_VENDOR_WEBSITES = {
    "adrianna papell": "https://www.adriannapapell.com/",
    "adora design": "https://adoraus.com/",
    "aidan mattox": "https://www.adriannapapell.com/collections/aidan-mattox-dresses",
    "alexander by daymor": "https://alexanderbydaymor.com/",
    "amarra": "https://www.amarra.com/",
    "andrea & leo": "https://andrealeocouture.com/",
    "ava presley": "https://www.avapresley.com/",
    "alex evenings": "https://alexevenings.com/",
    "badgley mischka": "https://badgleymischka.com/",
    "betsy & adam": "https://betsyandadam.com/",
    "bewicked": "https://bewicked.com/",
    "calla collection": "https://callacollection.com/",
    "cinderella couture": "https://cinderellacoutureusa.com/",
    "connected apparel": "https://connectedapparel.com/",
    "colors": "https://www.colorsdress.com/",
    "colette by daphne": "https://colettebydaphne.com/",
    "divine apparel": "https://divineapparelinc.com/",
    "ellie wilde": "https://elliewilde.com/",
    "eureka fashion": "https://fashioneureka.com/",
    "faviana": "https://faviana.com/",
    "gls": "https://glscollective.com/",
    "high couture": "https://www.highcoutureusa.com/",
    "ivonne d": "https://www.moncheribridals.com/",
    "jovani": "https://www.jovani.com/",
    "jessica angel": "https://jessicaangelshop.com/",
    "jewel badgley mischka": "https://badgleymischka.com/collections/jewel-badgley-mischka",
    "juliet": "https://julietdresses.com/",
    "kay unger": "https://kayunger.com/",
    "kiyonna": "https://www.kiyonna.com/",
    "ladivine": "https://ladivine.com/",
    "lara dresses": "https://lara.com/",
    "lenovia": "https://lenoviausa.com/",
    "london times": "https://maggylondon.com/collections/shop-all-london-timesauto",
    "mac duggal": "https://macduggal.com/",
    "maggy london": "https://maggylondon.com/",
    "marsoni": "https://www.colorsdress.com/collections/marsoni",
    "may queen": "https://www.mayqueenusa.com/",
    "mgny madeline gardner new york": "https://www.morilee.com/collections/mlny",
    "mnm couture": "https://mnmcouture.com/",
    "modessa couture": "https://modessacouture.com/",
    "montage": "https://www.moncheribridals.com/montage",
    "morgan & co": "https://morganco.nyc/",
    "nina canacci": "https://ninacanacci.com/",
    "nox anabel": "https://noxanabel.com/",
    "odrella": "https://odrella.com.tr/",
    "poly usa": "https://polyusa.com/",
    "portia & scarlett": "https://portiaandscarlett.com/",
    "primavera couture": "https://primaveracouture.com/",
    "rachel allan": "https://rachelallan.com/",
    "r&m richards": "https://rmrichards.nyc/",
    "rina di montella": "https://www.colorsdress.com/collections/rina-dimontella",
    "sl fashions": "https://slfashions.com/",
    "stella couture": "https://stellacouture.com/",
    "tadashi shoji": "https://www.tadashishoji.com/",
    "terani couture": "https://teranicouture.com/",
    "the dress outlet": "https://www.thedressoutlet.com/",
    "the dress outlet bridal": "https://www.thedressoutlet.com/collections/the-dress-outlet-bridal",
    "tina holly": "https://tinaholly.com.au/",
    "xscape": "https://xscapeevenings.com/",
}

VENDOR_ALIASES = {
    "adrianna papell dresses": "adrianna papell",
    "donna rico": "donna ricco",
    "gls dresses": "gls",
    "jewel by badgley mischka": "jewel badgley mischka",
    "lara": "lara dresses",
    "one33 social": "one 33 social",
    "portia and scarlett": "portia & scarlett",
}

# These vendors lack a verifiable, usable first-party product site.
VENDORS_WITHOUT_USABLE_OFFICIAL_CATALOG = frozenset({
    "aleta",
    "donna ricco",
    "eva fashion",
    "julia jordan",
    "le suit",
    "liv foster",
    "nightway",
    "nina leonard",
    "one 33 social",
    "tahari asl",
})


def _vendor_key(vendor: str) -> str:
    return " ".join(str(vendor or "").split()).casefold()


def official_vendor_website(vendor: str) -> str | None:
    key = _vendor_key(vendor)
    return OFFICIAL_VENDOR_WEBSITES.get(VENDOR_ALIASES.get(key, key))
