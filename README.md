<div align="center" id="head">


<table>
<tr>
<td><img src="readme-media/logo_arrows.png" alt="MoreArrows" width="140" /></td>
<td align="left">
<h1 style="margin:0">MoreArrows</h1>
<p style="margin:0.25em 0 0"><strong>Flèches dans les notes · Live Preview &amp; Reading View · Obsidian</strong><br/>Plugin · syntaxe Markdown · Native SVG Overlay</p>
</td>
</tr>
</table>

<a href="https://atelier.atechnologie.fr/" title="l'Atelier – Association de fabrication de livres et d'outils de recherche"><img src="https://raw.githubusercontent.com/Atelier-Recherche/.github/main/profile/logo.jpg" alt="l'Atelier" width="200" /></a>  
<sub>Développé par <a href="https://atelier.atechnologie.fr/">l'Atelier</a> — fabrication de livres et outils de recherche (EHESS)</sub>

<p>
🇫🇷 <a href="README.md"><b>Français</b></a> ·
🇬🇧 <a href="README.en.md">English</a> ·
🇩🇪 <a href="README.de.md">Deutsch</a> ·
🇪🇸 <a href="README.es.md">Español</a>
</p>

<p>
<a href="https://atelier.atechnologie.fr/"><img src="https://img.shields.io/badge/🌐_l'Atelier-atelier.atechnologie.fr-2d5016?style=for-the-badge" alt="Site l'Atelier" /></a>
<a href="https://github.com/Atelier-Recherche/more-arrows"><img src="https://img.shields.io/badge/📦_Dépôt-GitHub-181717?style=for-the-badge&logo=github" alt="Dépôt GitHub" /></a>
<a href="https://obsidian.md/plugins?search=BRAT#"><img src="https://img.shields.io/badge/⬇️_Plugin_Obsidian-BRAT-7c3aed?style=for-the-badge&logo=obsidian&logoColor=white" alt="Installer le plugin via BRAT" /></a>
</p>

</div>

---


## 📖 À propos

Plugin pour [Obsidian](https://obsidian.md/) qui permet de dessiner des flèches dans vos notes, comme si vous reliais à la main différentes parties du texte.

**MoreArrows V2 fonctionne à la fois en mode Aperçu en direct (Live Preview) et en mode Lecture (Reading View)** (Desktop et Mobile) grâce à un **calque SVG natif scopé par conteneur** — avec routage automatique de marge (**Auto-Track**), **styles de ligne** (`solid`, `dashed`, `dotted`), **étiquettes (labels)**, **Quick Insert & Presets**, **survol/appui pour focaliser (Hover/Tap-to-Focus)** et commandes **Edit/Delete atomiques**.

---

## ⬇️ Plugin Obsidian (BRAT)

1. 🔌 Installer **BRAT** : [Obsidian — BRAT](https://obsidian.md/plugins?search=BRAT#)
2. ➕ Ajouter ce dépôt avec l’option *« Add Beta plugin »* :  
   `https://github.com/Atelier-Recherche/more-arrows`

> **ID du plugin** : `more-arrows`

> 💡 Nos plugins peuvent être en attente de validation sur le catalogue Obsidian ; BRAT permet de les tester dès maintenant. Voir aussi 🌐 [l’Atelier](https://atelier.atechnologie.fr/).

---

## ✏️ Utilisation

### Dessiner des flèches

Tapez `{identifiant-flèche|couleur}` pour marquer le **début** d’une flèche, par ex. `{ma-flèche|#1e90ff}`.

Puis tapez `{identifiant-flèche}` ailleurs pour marquer la **fin** de la flèche : ici `{ma-flèche}`.

Une flèche est tracée du début vers la fin, le long de la marge.

```
Lorem ipsum dolor sit amet, consectetur {ma-flèche|#1e90ff} adipiscing elit. Tempus tortor ac, commodo purus.

Morbi et lacus suscipit, dignissim purus at, dapibus augue. {ma-flèche} Aliquam non lectus varius.
```

<img width="450" src="./screenshots/drawing-arrows.png" alt="Dessiner des flèches" />

---

### Flèches diagonales

Pour une flèche **diagonale**, ajoutez `|diagonal` au début de la flèche, par ex. `{ma-flèche2|#ff5555|diagonal}`.

```
Lorem ipsum dolor sit amet, consectetur {ma-flèche2|#ff5555|diagonal} adipiscing elit. Tempus tortor ac, commodo purus.

Morbi et lacus suscipit, dignissim purus at, dapibus {ma-flèche2} augue. Aliquam non lectus varius.
```

<img width="450" src="./screenshots/diagonal.png" alt="Flèches diagonales" />

---

### Flèches droites (straight)

Pour une ligne **droite** entre le début et la fin (sans suivre la marge), ajoutez `|straight` au début, par ex. `{ma-flèche3|#1e90ff|straight}`.

```
Lorem ipsum dolor sit amet, consectetur {ma-flèche3|#1e90ff|straight} adipiscing elit. Tempus tortor ac, commodo purus.

Morbi et lacus suscipit, dignissim purus at, dapibus {ma-flèche3} augue. Aliquam non lectus varius.
```

---

### Plusieurs flèches

Utilisez des **identifiants différents** pour plusieurs flèches, par ex. `{autre-flèche|orange}` :

```
Lorem ipsum dolor sit amet, {autre-flèche|orange} consectetur adipiscing elit. {ma-flèche3}

Morbi et lacus suscipit, dignissim purus at, dapibus augue. Aliquam non lectus varius, tempus tortor ac, commodo purus. {autre-flèche}
```

<img width="450" src="./screenshots/more-arrows.png" alt="Plusieurs flèches" />

---

### Multi-flèches

Un même début peut avoir **plusieurs fins** : une flèche est dessinée vers chaque `{identifiant}` correspondant.

```
Lorem ipsum dolor sit amet, {multi|limegreen} consectetur adipiscing elit.

Morbi et lacus suscipit, dignissim purus at, dapibus augue. Aliquam non lectus varius, tempus tortor ac, commodo purus. {multi}

Pellentesque posuere ex non facilisis bibendum. Integer iaculis dolor dignissim, ultrices ligula eu, malesuada metus. {multi}
```

<img width="450" src="./screenshots/multi-arrows.png" alt="Multi-flèches" />

---

### Flèches de marge : Auto-Track et position horizontale manuelle

Par défaut, si aucune piste n’est précisée, **Auto-Track** répartit automatiquement les flèches de marge qui se chevauchent dans des voies séparées (`0`–`30`), aussi bien en Live Preview qu’en Reading View.

Pour fixer manuellement la position horizontale d’une flèche **margin**, indiquez un entier entre **0** et **30** avec `|track` ou `|track=<0..30>`, par ex. `{ma-flèche|blue|10}` ou `{ma-flèche|blue|track=0}`.

```
Lorem ipsum dolor sit amet, {première|dodgerblue|20} consectetur adipiscing elit. {deuxième|limegreen|10}

Morbi et lacus suscipit, dignissim purus at, dapibus augue. {troisième|tomato} Aliquam non lectus varius, tempus tortor ac, commodo purus.

Pellentesque posuere {troisième} ex non facilisis bibendum. {deuxième}
Integer iaculis dolor dignissim, ultrices ligula eu, malesuada metus. {première}
```

<img width="450" src="./screenshots/adjusting-margin-arrows.png" alt="Position horizontale des flèches de marge" />

---

### Styles de ligne et étiquettes (V2)

- **Styles de ligne** : ajoutez `|style=dashed` ou `|style=dotted` (`solid` par défaut).
- **Étiquettes (labels)** : ajoutez `|label=Votre texte` (ou `|label:Votre texte`) sur n’importe quel type de flèche.
- **Orientation de l’étiquette** : ajoutez `|vertical` / `|horizontal` (ou `|orient=vertical` / `|orient=horizontal`) pour surcharger l’orientation par défaut.

```
Flux principal {flow1|#1e90ff, #60a5fa|straight,box|style=solid|label=24V DC}Relais{/flow1}

Alarme {alarm1|#ef4444|margin|style=dashed|label=Défaut|vertical} ... {alarm1}

Référence {ref1|#a855f7|diagonal|style=dotted|label=Voir note} ... {ref1}
```

---

### Quick Insert, Presets, Focus et Édition/Suppression atomiques (V2)

Disponibles via la palette de commandes (`Cmd/Ctrl + P`) et épinglables dans la barre mobile d’Obsidian :

- **Insert arrow (Quick Insert)** — fenêtre rapide avec IDs automatiques (`a1`, `a2`, …), palette de couleurs, styles de ligne, étiquettes et **Presets** en un clic (gérables dans les paramètres ; une liste de presets vidée volontairement reste vide après rechargement, et *Reset Default Presets* restaure les valeurs par défaut).
- **Insert matching arrow end** — insère la balise de fin `{id}` (ou `{id|box}...{/id}`) correspondant au dernier début ouvert.
- **Wrap selection as arrow box** — ouvre Quick Insert directement en mode `box`.
- **Edit arrow (Update start & ends)** — modifie les options, le mode `box` ou renomme un identifiant sur le début, toutes les fins et les balises `{/id}` en **une seule transaction atomique** (`Cmd/Ctrl + Z` annule tout en une fois ; utilise `cm.dispatch` de CodeMirror 6 et échoue proprement avec un avis sans modification partielle si `cm.dispatch` n’est pas disponible).
- **Delete arrow (Remove start & ends)** — supprime toutes les balises d’une flèche en **une seule étape Undo/Redo** tout en conservant intact le texte à l’intérieur des box (échoue proprement avec un avis si `cm.dispatch` de CodeMirror 6 n’est pas disponible).
- **Hover / Tap-to-Focus** — le survol (bureau) ou l’appui (mobile) sur une flèche, son étiquette, son point ou sa box met cette paire en évidence et atténue les autres sans bloquer la sélection de texte.

---

### Encadrés (box) et texte relié

Vous pouvez entourer un morceau de texte d’une **bordure** et faire partir la flèche du **milieu bas** de l’encadré vers le **milieu haut** de la cible (comme pour les autres types de flèches).

- **Début avec box** : ajoutez le sous-type `box` au type de flèche, par ex. `straight,box`, `diagonal,box`, ou seulement `box` pour une flèche de marge.
- **Fermeture** : `{/identifiant}` termine l’encadré ; tout le texte **entre** la fin du tag d’ouverture et cette balise est dans la box.
- **Fin avec box** : pour que l’**arrivée** soit aussi un encadré, utilisez `{identifiant|box}` comme fin de flèche (sans répéter tout le détail du début), puis `{/identifiant}` pour fermer.

**Deux couleurs** (séparées par une virgule) : la **première** colore la flèche, la **seconde** la bordure des box. Exemple : `{id|#1e90ff40, #fff|straight,box}`.

Si la fin `{id|box}` ne précise pas de couleur de bordure, elle **reprend la couleur de bordure du début** (la deuxième couleur si vous en avez donné deux), puis sinon la couleur de la flèche.

Exemple minimal (deux box reliées avec le même identifiant) :

```
phrase de test {arrow3|#1e90ff40, #fff|straight,box} mon texte à entourer {/arrow3} de test

phrase de test {arrow3|box} mon texte à entourer {/arrow3} de test
```

Les balises `{/identifiant}` sont masquées à l’affichage (sauf lorsque le curseur est dessus pour pouvoir éditer). Les points ● aux extrémités sont masqués quand l’identifiant est en mode box.

---

### Pointes de flèche

- Ajoutez une pointe au **début** : `|arrow` sur le tag de début.
- Retirez la pointe à la **fin** : `{identifiant|no-arrow}` sur le tag de fin.

```
Lorem ipsum dolor sit amet, {double|#3d6eff|arrow} consectetur adipiscing elit.

Morbi et lacus suscipit, {double} dignissim purus at, dapibus augue. {ligne|#9d6efa} Aliquam non lectus varius, tempus tortor ac, commodo purus.

Pellentesque posuere ex non facilisis bibendum. {ligne|no-arrow}
```

<img width="450" src="./screenshots/arrowheads.png" alt="Pointes de flèche" />

---

### Navigation entre les flèches

Quand le curseur est **en dehors** de la syntaxe `{…}`, les identifiants sont affichés comme un petit cercle ● pour un rendu plus propre.

Un clic sur un ● fait défiler l’éditeur vers l’**identifiant suivant** correspondant, pratique dans les longues notes.

---

## 📘 Syntaxe complète

**Début de flèche** — prend en charge à la fois les options **clé=valeur** (`key=value`, recommandées en V2) et **positionnelles** (compatibles V1) dans `{identifiant|...}` :

| Champ / Clé | Formes positionnelles ou `clé=valeur` | Description |
| :--- | :--- | :--- |
| `identifiant` | Premier segment | Chaîne unique liant le début et la/les fin(s). |
| `color` | `color=<css[,boxCss]>` ou couleur(s) positionnelle(s) | Couleur CSS (`red`, `#1e90ff`, couleur personnalisée). Pour les box : deux couleurs séparées par une virgule : **flèche**, puis **bordure** (ex. `#1e90ff, #60a5fa`). |
| `type` | `type=<margin\|diagonal\|straight[,box]\|box>` ou mot-clé | Géométrie de la flèche et mode `box` optionnel. Défaut : `margin`. |
| `track` | `track=<0..30>` ou entier `0`–`30` | Fixe manuellement la voie d’une flèche **margin**. Si omis, **Auto-Track** alloue une voie automatiquement. |
| `opacity` | `opacity=<0..1>` ou décimal `(0, 1)` | Opacité entre 0 et 1 (ex. `0.6`). Défaut : `1`. |
| `head` | `head=arrow\|no-arrow` ou `arrow` / `no-arrow` | Pointe au **début** de la flèche. Défaut : `no-arrow`. |
| `style` | `style=solid\|dashed\|dotted` | Motif du trait SVG. Défaut : `solid`. |
| `label` | `label=<texte>` ou `label:<texte>` | Étiquette affichée le long de la flèche. |
| `orient` | `orient=vertical\|horizontal` ou `vertical` / `horizontal` | Orientation du texte de l’étiquette. |

> Les options `clé=valeur` inconnues sont ignorées en toute sécurité au lieu d’être interprétées comme des couleurs CSS. Les balises situées dans les blocs de code (`` ``` `` / `~~~`), le code en ligne (`` ` ``) et les blocs/expressions mathématiques (`$...$`, `$$...$$`) sont automatiquement ignorées.

**Fin de flèche** :

- `{identifiant}` — fin classique (avec pointe).
- `{identifiant|no-arrow}` — sans pointe à l’arrivée.
- `{identifiant|box}` — fin qui ouvre une **box** ; le texte jusqu’à `{/identifiant}` est encadré.
- `{identifiant|box|#couleur}` / `{identifiant|box|no-arrow}` / `{identifiant|box|no-arrow|#couleur}` — fin en mode `box` avec couleur de bordure personnalisée et/ou `no-arrow`.

**Fermeture de box** : `{/identifiant}` — ferme l’encadré ouvert par un début ou une fin en mode `box`.

Une flèche est tracée du début vers **toutes** les fins portant le même identifiant.

---

## ⚠️ Limitations

- Le **mode Source** affiche la syntaxe Markdown brute `{...}` sans tracer de flèches SVG ; passez en **Live Preview** ou **Reading View** pour afficher le rendu.
- Les commandes multi-balises **Edit arrow** et **Delete arrow** requièrent une transaction CodeMirror 6 unique (`cm.dispatch`) et refusent toute écriture partielle dans un éditeur non pris en charge.
- Les flèches relient des ancres au sein d’une même note (les connexions inter-notes sont prévues en V3 Phase 5).

---

## 🤝 Contribution

Les contributions et les PR sont les bienvenues.

---

## 📜 Provenance

Ce dépôt est maintenu par [l'Atelier](https://atelier.atechnologie.fr/) et s’appuie sur le plugin original [Arrows](https://github.com/artisticat1/arrows) de **artisticat1** (licence MIT). L’auteur original est crédité comme contributeur du projet d’origine.

> **Catalogue Obsidian** : si vous soumettez ce plugin au catalogue communautaire, la politique Obsidian sur les forks peut exiger l’accord écrit de l’auteur original ou la preuve qu’il est injoignable et inactif depuis 6 mois.

---

## 📦 Catalogue Obsidian

| Élément | Détail |
| --- | --- |
| **ID plugin** | `more-arrows` |
| **Dépôt** | [github.com/Atelier-Recherche/more-arrows](https://github.com/Atelier-Recherche/more-arrows) |
| **Licence** | MIT — [LICENSE](LICENSE) |
| **Réseau** | non |
| **Release** | `.\Release-Plugin.ps1` |

---

## 🙏 Remerciements

MoreArrows V2 effectue le rendu des flèches via un **calque SVG natif scopé par conteneur** (remplaçant la bibliothèque `leader-line` utilisée à l’origine dans le plugin [Arrows](https://github.com/artisticat1/arrows)).

---

## 🔗 Ressources

| | |
| --- | --- |
| 🌐 **l'Atelier** | [atelier.atechnologie.fr](https://atelier.atechnologie.fr/) |
| 📦 **Dépôt** | [github.com/Atelier-Recherche/more-arrows](https://github.com/Atelier-Recherche/more-arrows) |
| 🔌 **Obsidian** | [obsidian.md](https://obsidian.md/) |
| 📐 **Conception technique V2** | [docs/technical-design-v2.md](docs/technical-design-v2.md) |
| 🧭 **Conception technique V3** | [docs/technical-design-v3.md](docs/technical-design-v3.md) |
| 🔗 **Contrat d’identité des ancres** | [docs/anchor-identity-contract.md](docs/anchor-identity-contract.md) |
| 🛠️ **Guide Build & Deploy** | [docs/build-and-deploy.md](docs/build-and-deploy.md) |

---

<div align="center">

<sub>🇫🇷 <a href="README.md">Français</a> · <a href="README.en.md">🇬🇧 English</a> · <a href="README.de.md">🇩🇪 Deutsch</a> · <a href="README.es.md">🇪🇸 Español</a> · MoreArrows — <a href="https://atelier.atechnologie.fr/">l'Atelier</a></sub>

</div>
