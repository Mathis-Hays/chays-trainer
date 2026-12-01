/**
 * board/boardLogic.js
 * ──────────────────────────────────────────────────────────────────────────
 * Logique du mode « Jouer » (récitation + construction manuelle) :
 *   - Clics sur l'échiquier, coups de l'adversaire (libres) et du joueur
 *   - Validation contre la base : UNE SEULE réponse par position de mon camp
 *   - Indice textuel (type de pièce), annulation, réinitialisation
 * Import / export : dataPanel.js, pgn.js · Édition des coups : treeView.js (onglet Arbre)
 *
 * Modèle : openingDB[clé] = { move, san, attempts, failures, path?, ply?, due? }
 *   - position inconnue          → le coup devient la référence (attempts 0, due = maintenant : il sera
 *                                  proposé dès la prochaine séance d'Entraînement)
 *   - bon coup / mauvais coup    → verdict affiché, mais RIEN n'est compté : seul l'Entraînement fait
 *                                  évoluer les statistiques et le planning de révision (newEntry, storage.js)
 * Aucune profondeur maximale : l'arbre se prolonge tant que des coups sont joués.
 */

'use strict';

// ─── OUTILS MOTEUR (sans effet sur l'affichage) ───────────────────────────────

// Replace l'échiquier (avec historique navigable) après la suite de coups UCI donnée.
// opts.animateLast : le dernier coup est animé (position qui arrive d'un coup, comme au contre-la-montre).
// opts.fen : position de départ des coups (Analyse depuis une position posée) ; sinon la position initiale.
function loadPositionFromPath(moves, opts) {
    clearErrorFx();
    _resetHint();
    parseFEN((opts && opts.fen) || INIT_FEN);
    moveHistory = []; lastFrom = -1; lastTo = -1;
    selected = null; legalMoves = []; hintPiece = null; awaitingPromotion = null;
    resetNavCursor();
    moves.forEach(u => { const m = _parseUci(u); applyMove(m.from, m.to, m.promo); });
    if (opts && opts.animateLast && moves.length) { const m = _parseUci(moves[moves.length - 1]); animateNextMove(m.from, m.to); }
    renderMoves();
    renderBoard();
    if (typeof updateNavButtons === 'function') updateNavButtons();
}

// ─── LOGIQUE DE CLIC ──────────────────────────────────────────────────────────

function handleClick(idx) {
    const mode = GameModes.current();
    if (mode.backToLive() || mode.inputBlocked()) return;       // séance, Jouer, Finales : toucher ramène d'abord au présent ; aperçu, cinématique
    if (mode.onSquare) { mode.onSquare(idx); return; }            // éditeur de position : poser, retirer, déplacer

    // Si on visualise une position passée (navigation Précédent/Suivant),
    // jouer ici doit relancer la partie réelle à partir de cette position :
    // elle devient le nouveau point de départ effectif (nouvelle variante).
    // Les coups de l'ancienne ligne qui suivaient ce point sont retirés de
    // l'historique de session (mais restent en base s'ils y avaient été
    // enregistrés) ; on les remplace par la nouvelle ligne qui va être jouée.
    if (navCursor !== -1) {
        _syncEngineToNavCursor();
    }

    const p = board[idx];

    // Sélection initiale : seules les pièces du camp dont c'est le tour
    if (selected === null) {
        if (!p) return;
        if ((turn === 'w') !== isWhite(p)) return;
        selected   = idx;
        legalMoves = getLegalMoves(idx);
        hintPiece  = null;
        renderBoard();
        return;
    }

    // Désélection
    if (selected === idx) { selected = null; legalMoves = []; renderBoard(); return; }

    if (legalMoves.includes(idx)) {
        if (turn !== playerColor && !GameModes.current().playsBothSides) {      // Analyse : les deux camps passent par executePlayerMove
            executeOpponentMove(selected, idx);
        } else {
            executePlayerMove(selected, idx);
        }
    } else if (p && ((turn === 'w') === isWhite(p))) {
        // Changement de pièce sélectionnée (même camp)
        selected   = idx;
        legalMoves = getLegalMoves(idx);
        renderBoard();
    } else {
        selected = null; legalMoves = [];
        renderBoard();
    }
}

// ─── SYNCHRONISATION ENGIN ↔ POSITION AFFICHÉE EN NAVIGATION ─────────────────
// Reconstruit l'état réel du moteur (board/turn/castling/enPassant) pour
// qu'il corresponde exactement à la position actuellement affichée par
// renderNavBoard(), tronque l'historique de session à ce point, puis sort
// du mode navigation. Après cet appel, la position affichée == la position
// réelle du moteur : on peut jouer normalement (sélection + coup).

function _syncEngineToNavCursor() {
    if (navCursor === -1) return;

    // Position initiale : on repart de zéro (toute l'ancienne ligne est écartée).
    if (navCursor === NAV_START) {
        const first    = moveHistory[0];
        board          = first.boardBefore.slice();
        castlingRights = { ...first.castlingBefore };
        enPassant      = first.epBefore;
        turn           = first.turnBefore;
        lastFrom = -1; lastTo = -1;
        moveHistory = [];
        selected = null; legalMoves = []; hintPiece = null;
        resetNavCursor();
        renderMoves();
        return;
    }
    const snap = moveHistory[navCursor];

    board          = snap.boardBefore.slice();
    castlingRights = { ...snap.castlingBefore };
    enPassant      = snap.epBefore;

    applyMoveRaw(snap.from, snap.to);
    if (snap.promo) {
        board[snap.to] = snap.turnBefore === 'w' ? snap.promo.toUpperCase() : snap.promo.toLowerCase();
    } else if (board[snap.to] && board[snap.to].toUpperCase() === 'P') {
        const r2 = Math.floor(snap.to / 8);
        if (r2 === 7) board[snap.to] = 'Q';
        if (r2 === 0) board[snap.to] = 'q';
    }

    turn     = snap.turnBefore === 'w' ? 'b' : 'w';
    lastFrom = snap.from;
    lastTo   = snap.to;

    // Tout ce qui suivait ce coup dans la session devient l'ancienne ligne ;
    // la nouvelle variante qui va être jouée à partir d'ici prend sa place.
    moveHistory = moveHistory.slice(0, navCursor + 1);

    selected   = null;
    legalMoves = [];
    hintPiece  = null;

    resetNavCursor();   // navCursor = -1 + updateNavButtons()
    renderMoves();
}

// ─── APPLICATION CENTRALISÉE D'UN COUP (état + rendu) ────────────────────────

// Son d'un coup de la position affichée : une pièce du camp adverse sonne plus grave. Avant applyMove.
function playBoardMoveSound(from, to, promo) {
    const p = board[from] || '', side = p === p.toUpperCase() ? 'w' : 'b';
    playMoveSound(from, to, promo, p !== '' && side !== playerColor);
}

// badge : verdict « ok » sur la case d'arrivée (aussi posé par un statut 'ok').
function _commitMove(from, to, promo, newDbKey, statusMsg, statusType, statusDetail, badge) {
    _resetHint();
    _suggestHintKey = null;
    playBoardMoveSound(from, to, promo);    // avant applyMove : détecte la capture
    animateNextMove(from, to);
    applyMove(from, to, promo, newDbKey);   // met à jour board/turn/moveHistory + renderMoves()
    setSquareBadge((badge || statusType === 'ok') ? to : -1, 'ok');
    if (typeof refreshTree === 'function') refreshTree();
    selected = null; legalMoves = []; hintPiece = null;
    resetNavCursor();
    if (statusMsg) setStatus(statusMsg, statusType || 'info', statusDetail);
    renderBoard();
}

// ─── COUP DE L'ADVERSAIRE ─────────────────────────────────────────────────────

// Transposition : la position (clé FEN) est déjà connue, mais atteinte par un autre ordre de coups.
function _isTransposition(entry) {
    if (!entry || !entry.path) return false;
    const now = moveHistory.map(m => moveToStr(m.from, m.to, m.promo));
    return entry.path.slice(0, -1).join(' ') !== now.join(' ');
}

// Promotion automatique en dame (Paramètres › Jeu), sauf si Alt est maintenu pendant le coup.
const _autoPromo = () => appSettings.autoQueen && !(typeof altHeld !== 'undefined' && altHeld) ? 'Q' : undefined;

function executeOpponentMove(from, to, promo) {
    if (promo === undefined && isPromotion(from, to)) promo = _autoPromo();
    if (promo === undefined) {
        if (isPromotion(from, to)) {
            awaitingPromotion = { from, to, isOpponent: true };
            showPromotion();
            return;
        }
        promo = null;
    }
    const san = formatSanText(toAlgebraic(from, to, promo), turn);
    if (recordOppReply(positionKey(), moveToStr(from, to, promo))) saveOpp();   // réponse adverse connue
    _commitMove(from, to, promo, null, `Adversaire : ${san}`, 'info', 'À vous de répondre.');
    // Position déjà au répertoire mais atteinte par un autre ordre de coups : la réponse mémorisée s'applique.
    if (turn === playerColor && _isTransposition(openingDB[positionKey()])) {
        setStatus(`Adversaire : ${san}`, 'info', 'Transposition : position déjà connue par un autre ordre de coups.');
    }
}

// ─── COUP DU JOUEUR ───────────────────────────────────────────────────────────

function _rejectMove(toIdx, msg, detail, fromIdx) {
    selected = null; legalMoves = []; hintPiece = null;
    renderBoard();
    flashWrong(toIdx, fromIdx);
    playSound('error');
    setStatus(msg, 'err', detail);
    _suggestHintKey = positionKey();        // l'Indice est mis en avant jusqu'au prochain coup
    _syncHintBtn();
}

function executePlayerMove(from, to, promo) {
    if (promo === undefined && isPromotion(from, to)) promo = _autoPromo();
    if (promo === undefined) {
        if (isPromotion(from, to)) {
            awaitingPromotion = { from, to, isOpponent: false };
            showPromotion();
            return;
        }
        promo = null;
    }

    const mode = GameModes.current();
    if (mode.onMove) { mode.onMove(from, to, promo); return; }      // Entraînement, Finales, Analyse

    const key    = positionKey();
    const entry  = openingDB[key];
    const movStr = moveToStr(from, to, promo);
    const san    = toAlgebraic(from, to, promo);

    const pathNow = moveHistory.map(m => moveToStr(m.from, m.to, m.promo));

    if (!entry) {
        // Position inconnue → ce coup devient l'unique réponse de référence.
        openingDB[key] = newEntry(movStr, san, pathNow.concat(movStr));
        saveDB();
        noteChange(1);
        const mover = turn, ply = pathNow.length;
        _commitMove(from, to, promo, key, null, null, null, true);
        _showReceipt(key, san, mover, ply);

    } else if (_solutionKey === key) {
        if (movStr === entry.move) _commitMove(from, to, promo, null, '✓ Solution jouée', 'info');
        else _rejectMove(to, "✗ Ce n'est pas le coup de la solution.", undefined, from);

    } else if (movStr === entry.move) {
        // Bon coup (sur une transposition : la progression continue, le path d'origine est conservé).
        const transp = _isTransposition(entry);
        if (!entry.path) { entry.path = pathNow.concat(movStr); entry.ply = entry.path.length; saveDB(); }
        _commitMove(from, to, promo, null, transp ? '✓ Correct ! (transposition)' : '✓ Correct !', 'ok');

    } else {
        // Mauvais coup : refusé, la bonne réponse n'est pas dévoilée.
        _rejectMove(to, '✗ Pas le bon coup', 'Réessayez, ou appuyez sur Indice.', from);
        noteMistake(key);
    }
}

// Indice automatique (Paramètres › Jeu) : après N erreurs d'affilée sur la même position.
let _mistakeRun = { key: null, n: 0 };
function noteMistake(key) {
    if (_mistakeRun.key !== key) _mistakeRun = { key, n: 0 };
    _mistakeRun.n++;
    const after = appSettings.hintAfter;
    if (after && _mistakeRun.n >= after && _hintKey !== key) showHint();
}

// ─── INDICE EN TROIS PALIERS ──────────────────────────────────────────────────
// Un même bouton (et la touche Espace), trois paliers (chantier « Échiquier et séance », 18 novembre 2026) :
//   1er appui : type de pièce à jouer (« déplacez un Fou »), les pièces de ce type soulignées ;
//   2e appui : la pièce exacte, case cerclée de laiton ;
//   3e appui : la solution, coup attendu surligné (halo doré).
// Le libellé dit ce que donnera l'appui suivant (Indice, Pièce, Solution) et trois points marquent le palier.
// Ce que coûte chaque palier est décidé par le mode : l'Entraînement note (hintLevel(), recordReview) dans les seules
// séances de révision (TRAIN_SCORED, training.js) ; Jouer ne compte rien, ni l'indice ni la solution (showSolution).
// Les finales ont leurs propres indices (endgameHint).

const PIECE_HINT = { P: 'un Pion', N: 'un Cavalier', B: 'un Fou', R: 'une Tour', Q: 'une Dame', K: 'le Roi' };
const PIECE_THE  = { P: 'le Pion', N: 'le Cavalier', B: 'le Fou', R: 'la Tour', Q: 'la Dame', K: 'le Roi' };

let _suggestHintKey = null;   // position où un coup vient d'être refusé : l'Indice y est mis en avant
let _hintKey      = null;     // position pour laquelle l'indice a été donné
let _hintStep     = 0;        // palier atteint sur _hintKey : 1 = type de pièce, 2 = pièce exacte
let _solutionKey  = null;     // position dont la solution a été dévoilée en mode Jouer
let _solutionMove = null;     // { key, from, to } : coup surligné par le halo

// Palier d'indice reçu dans la position réelle : 0 (aucun), 1 (type), 2 (pièce exacte). La solution se lit à part.
function hintLevel(key = positionKey()) { return _hintKey === key ? _hintStep : 0; }

function showHint() {
    const mode = GameModes.current();
    if (mode.onHint) { mode.onHint(); return; }
    if (mode.inputBlocked()) return;
    if (mode.sessionCursor) mode.backToLive();                    // séance : l'indice porte sur la position en cours
    else if (navCursor !== -1 && !mode.backToLive(true)) _syncEngineToNavCursor();   // Jouer : l'indice porte sur le présent
    if (turn !== playerColor) {
        setStatus("L'indice n'est disponible que pour vos propres coups.", 'info');
        return;
    }
    const key   = positionKey();
    const entry = openingDB[key];
    if (!entry) { setStatus("Aucun indice — cette position n'est pas encore dans la base.", 'info'); return; }
    if (_hintKey === key && _hintStep >= 2) { showSolution(); return; }
    const step  = _hintKey === key ? 2 : 1;
    _hintKey = key; _hintStep = step;
    const piece = (board[squareToIdx(entry.move.slice(0, 2))] || '').toUpperCase();
    selected = null; legalMoves = []; hintPiece = null;
    renderBoard();
    // Le détail met bout à bout des phrases entières (coût du mode) : chacune est traduite, puis l'ensemble est marqué.
    const say = (...parts) => I18n.mark(parts.filter(Boolean).map(s => I18n.t(s)).join(''));
    if (step === 1) setStatus(`Indice : déplacez ${PIECE_HINT[piece] || 'une pièce'}.`, 'hint', say('Appuyez encore pour voir laquelle.', mode.hintCost(1)));
    else setStatus(`Indice : ${PIECE_THE[piece] || 'la pièce'} de ${entry.move.slice(0, 2)}.`, 'hint',
        say('Appuyez encore pour voir la solution.', mode.hintCost(2), mode.solutionCost()));
}

// Repères de l'indice sur l'échiquier réel (lus par renderBoard) : { type: [cases], ring: case } ou null.
function hintMarks() {
    const key = positionKey();
    if (_hintKey !== key || !_hintStep || navCursor !== -1 || turn !== playerColor || _solutionMove && _solutionMove.key === key) return null;
    const entry = openingDB[key];
    if (!entry) return null;
    const from = squareToIdx(entry.move.slice(0, 2)), p = board[from];
    if (!p) return null;
    if (_hintStep >= 2) return { type: [], ring: from };
    const type = [];
    board.forEach((q, i) => { if (q === p) type.push(i); });
    return { type, ring: -1 };
}

function showSolution() {
    const mode = GameModes.current();
    if (mode.onSolution) { mode.onSolution(); return; }
    const key   = positionKey();
    const entry = openingDB[key];
    if (!entry || turn !== playerColor) return;
    _solutionKey = key;
    revealSolution(entry);
    setStatus(`Solution : ${formatSanText(entry.san, turn)}`, 'hint', 'Jouez-le pour continuer.');
}

// Surligne le coup de `entry` (pièce + case d'arrivée) avec le halo doré.
function revealSolution(entry) {
    selected   = squareToIdx(entry.move.slice(0, 2));
    legalMoves = [squareToIdx(entry.move.slice(2, 4))];
    hintPiece  = null;
    _solutionMove = { key: positionKey(), from: selected, to: legalMoves[0] };
    renderBoard();
}

// Appelé à chaque rendu de l'échiquier : libellé Indice / Solution et halo, d'après la position réelle.
function _syncHintBtn() {
    const key = positionKey(), m = _solutionMove;
    const fx  = !!m && m.key === key && navCursor === -1 && selected === m.from && legalMoves.length === 1 && legalMoves[0] === m.to;
    const el  = document.getElementById('board');
    if (el) el.classList.toggle('show-solution', fx);
    const mode = GameModes.current();
    const live = _hintKey === key && turn === playerColor && navCursor === -1;
    const step = live ? _hintStep : 0;                              // palier déjà donné : le bouton annonce le suivant
    const sol = mode.hintToSolution && step >= 2;
    const off = _hintBlocked();
    const suggest = !off && !step && _suggestHintKey === key && navCursor === -1;
    const pips = n => `<span class="hint-pips" aria-hidden="true">${[1, 2, 3].map(i => `<i${i <= n ? ' class="on"' : ''}></i>`).join('')}</span>`;
    document.querySelectorAll('.tb-hint').forEach(b => {
        b.disabled = !!off;
        b.classList.toggle('is-suggest', suggest);
        b.title = off || (sol ? `Voir la solution (Espace)${mode.solutionNote}`
                        : step ? `Montrer la pièce (Espace)${mode.pieceNote}`
                        : `Indice (Espace)${mode.hintNote}`);
        const state = sol ? 'sol' : step ? 'piece' : off ? 'off' : 'hint';   // indisponible : le libellé le dit, la raison est en infobulle
        if (b.dataset.sol === state) return;
        b.dataset.sol = state;
        b.innerHTML   = sol ? `${ico('flame')}<span class="btn-label">Solution</span>${pips(2)}`
                      : step ? `${ico('lightbulb')}<span class="btn-label">Pièce</span>${pips(1)}`
                      : `${ico('lightbulb')}<span class="btn-label">Indice${off ? '<span class="hint-off"> indisponible</span>' : ''}</span>`;
    });
    Bus.emit('ui:refresh');          // le centre du dock suit l'Indice (téléphone)
}

// Jouer : raison pour laquelle l'Indice est indisponible dans la position AFFICHÉE ('' s'il est disponible).
function _hintBlocked() {
    if (gameMode !== 'play') return '';
    let pos;
    try { pos = Chess.fromFen(displayedFen()); } catch (e) { return ''; }
    if (pos.turn !== playerColor) return 'Au tour de l\'adversaire';
    return openingDB[Chess.key(pos)] ? '' : 'Position inconnue : jouez votre coup pour l\'enregistrer';
}

function _resetHint() { _hintKey = null; _hintStep = 0; _solutionKey = null; _solutionMove = null; }

// ─── CONFIRMATION MODALE ──────────────────────────────────────────────────────

// ─── ANALYSE DE L'ARBRE : COUPS ORPHELINS ─────────────────────────────────────
// Graphe des positions de MON camp : de l'entrée K, on joue sa réponse, puis
// TOUTES les réponses légales de l'adversaire ; chaque position (à mon trait)
// déjà en base est un enfant. Un coup est « orphelin » s'il n'est plus atteignable
// depuis la position initiale une fois K supprimé (ou modifié) — les transpositions
// vers d'autres lignes encore valides l'empêchent donc d'être orphelin.

function _loadEngineAt(key) {
    const e = openingDB[key];
    if (e && e.path) {                                   // état exact (roque, en passant) via la ligne
        parseFEN(INIT_FEN);
        e.path.slice(0, -1).forEach(_applyUciRaw);
        if (positionKey() === key) return;
    }
    parseFEN(key);                                       // repli : droits de roque déduits des pièces
    castlingRights = {
        K: board[4] === 'K' && board[7] === 'R',  Q: board[4] === 'K' && board[0] === 'R',
        k: board[60] === 'k' && board[63] === 'r', q: board[60] === 'k' && board[56] === 'r'
    };
    enPassant = -1;
}

// Appelle cb() après chaque coup légal du camp au trait (état restauré entre deux appels).
function _forEachChild(cb) {
    const sb = board.slice(), st = turn, sc = { ...castlingRights }, se = enPassant;
    Chess.legalHere().forEach(u => {
        const san = _applyUciRaw(u);
        cb(u, san);
        board = sb.slice(); turn = st; castlingRights = { ...sc }; enPassant = se;
    });
}

function _childKeys(ctx, key, move) {
    const ck = key + '|' + move;
    if (ctx.cache.has(ck)) return ctx.cache.get(ck);
    const out = [];
    _withEngineSnapshot(() => {
        _loadEngineAt(key);
        if (!board[_parseUci(move).from]) return;
        _applyUciRaw(move);
        _forEachChild(() => out.push(positionKey()));
    });
    ctx.cache.set(ck, out);
    return out;
}

function _reachableKeys(ctx, db) {
    if (!ctx.roots) {
        ctx.roots = [];
        _withEngineSnapshot(() => {
            parseFEN(INIT_FEN);
            if (playerColor === 'w') ctx.roots.push(positionKey());
            else _forEachChild(() => ctx.roots.push(positionKey()));
        });
    }
    const seen  = new Set();
    const stack = ctx.roots.filter(k => db[k]);
    while (stack.length) {
        const k = stack.pop();
        if (seen.has(k)) continue;
        seen.add(k);
        _childKeys(ctx, k, db[k].move).forEach(c => { if (db[c] && !seen.has(c)) stack.push(c); });
    }
    return seen;
}

// Clés des coups en aval qui deviendraient inaccessibles si `key` est supprimé
// (newMove = null) ou si sa réponse est remplacée par `newMove`.
function findOrphans(key, newMove) {
    const ctx    = { cache: new Map(), roots: null };
    const before = _reachableKeys(ctx, openingDB);
    if (!before.has(key)) return [];
    const hypo = Object.assign({}, openingDB);
    if (newMove) hypo[key] = Object.assign({}, openingDB[key], { move: newMove });
    else         delete hypo[key];
    const after = _reachableKeys(ctx, hypo);
    return [...before].filter(k => k !== key && !after.has(k));
}

function _orphanMessage(verb, n) {
    return `Attention : la ${verb} de ce coup rendra ${n} coup(s) en aval inaccessible(s). Voulez-vous également nettoyer ces branches orphelines ? (Tout est conservé 30 jours dans la corbeille.)`;
}

// Supprime des coups de la base active après les avoir placés dans la corbeille (30 jours).
// Renvoie false (rien n'est supprimé) si la corbeille n'a pas pu les accueillir.
function _deleteEntries(keys) {
    if (!trashEntries(keys)) return false;
    keys.forEach(k => { delete openingDB[k]; });
    saveDB();
    noteChange(keys.length);
    return true;
}

// Supprime l'entrée `key` après confirmation ; propose aussi les branches devenues inaccessibles.
// onDone(nombre de coups orphelins supprimés en plus) n'est appelé que si la suppression a eu lieu.
function confirmDeleteEntry(key, message, onDone) {
    const orphans = findOrphans(key, null);
    const finish  = extra => { if (_deleteEntries([key].concat(extra))) onDone(extra.length); };
    if (!orphans.length) {
        askConfirm(message, () => finish([]));
    } else {
        askConfirmChoice(_orphanMessage('suppression', orphans.length),
            { cascade: `Supprimer aussi les ${orphans.length} coup(s) orphelin(s)`, solo: 'Supprimer ce coup seulement' },
            () => finish(orphans), () => finish([]));
    }
}

// ─── ANNULATION / MODIFICATION D'UN COUP ENREGISTRÉ ──────────────────────────
// - Dernier coup = coup adverse : simple retour arrière, la base n'est pas touchée.
// - Dernier coup = mon coup     : après confirmation, l'entrée de la position
//   d'origine est effacée, on revient à cette position et le prochain coup joué
//   devient la nouvelle réponse de référence (attempts 1, failures 0).

// Clé de la position d'avant un coup de l'historique (roques et prise en passant compris).
function _keyBeforeMove(m) {
    return _withEngineSnapshot(() => {
        board = m.boardBefore.slice(); turn = m.turnBefore;
        castlingRights = { ...m.castlingBefore }; enPassant = m.epBefore;
        return positionKey();
    });
}

function undoMove() {
    if (moveHistory.length === 0) { setStatus('Aucun coup à annuler.', 'info'); return; }

    const last = moveHistory[moveHistory.length - 1];

    if (last.turnBefore !== playerColor) {
        // Réponse adverse annulée : on l'oublie si elle ne mène à rien dans le répertoire.
        const childKey = positionKey();
        const posKey   = _keyBeforeMove(last);
        if (!openingDB[childKey] && forgetOppReply(posKey, moveToStr(last.from, last.to, last.promo))) saveOpp();
        performUndo();
        if (typeof refreshTree === 'function') refreshTree();
        setStatus('Coup adverse annulé', 'info', 'Choisissez une autre branche.');
        return;
    }

    // Clé de la position AVANT mon coup (celle de l'entrée à effacer).
    const key = _keyBeforeMove(last);

    if (!openingDB[key]) {                       // rien d'enregistré (déjà supprimé depuis l'Arbre)
        performUndo();
        setStatus('Coup annulé.', 'info');
        return;
    }

    confirmDeleteEntry(key, 'Voulez-vous effacer ce coup de votre répertoire pour en enregistrer un nouveau ? (Il est conservé 30 jours dans la corbeille.)', extra => {
        performUndo();
        if (typeof refreshTree === 'function') refreshTree();
        setStatus('Coup effacé', 'new', 'Jouez le nouveau coup de référence.'
            + (extra ? ` ${extra} coup(s) orphelin(s) nettoyé(s).` : ''));
    });
}

// ─── REÇU DE COUP (Jouer) ─────────────────────────────────────────────────────
// Mon coup vient de devenir la réponse d'une position inconnue : la barre d'état le confirme et propose
// « Annuler » sans confirmation, tant que la position affichée est celle d'après ce coup. Tout autre message
// de la barre d'état retire le bouton (setStatus) ; une autre action (◀, coup, mode) invalide le reçu.

let _receiptKey = null;        // clé de la position AVANT le coup enregistré

function _showReceipt(key, san, mover, ply) {
    const num = Math.floor(ply / 2) + 1, prefix = mover === 'w' ? `${num}.` : `${num}…`;
    setStatus(`Réponse enregistrée : ${prefix} ${formatSanText(san, mover)}`, 'ok',
        `${currentRepertoire} · ${mover === 'w' ? 'Blancs' : 'Noirs'}`,
        { action: 'Annuler', icon: 'rotate-ccw', run: undoRecordedMove, title: 'Retirer ce coup du répertoire (il va dans la corbeille, 30 jours)' });
    _receiptKey = key;
}

// Le reçu est-il encore valable ? Position actuelle affichée, dernier coup = mon coup enregistré, toujours au répertoire.
function _receiptValid() {
    if (_receiptKey === null || gameMode !== 'play' || navCursor !== -1 || !moveHistory.length) return false;
    const last = moveHistory[moveHistory.length - 1];
    return last.turnBefore === playerColor && _keyBeforeMove(last) === _receiptKey && !!openingDB[_receiptKey]
        && !!document.querySelector('#status-bar .status-act');
}

// « Annuler » du reçu : l'entrée part à la corbeille (comme « Corriger », sans la fenêtre de confirmation),
// puis le coup est défait. Si le reçu n'est plus valable, c'est « Corriger » (undoMove, avec confirmation).
function undoRecordedMove() {
    if (!_receiptValid()) { _receiptKey = null; undoMove(); return; }
    const key = _receiptKey, last = moveHistory[moveHistory.length - 1], label = _plyLabelOf(last);
    _receiptKey = null;
    if (!_deleteEntries([key])) { setStatus('Impossible d\'annuler', 'err', 'La corbeille n\'a pas pu garder ce coup.'); return; }
    performUndo();
    if (typeof refreshTree === 'function') refreshTree();
    setStatus(`${label} mis à la corbeille`, 'trash', 'Jouez un autre coup, ou rétablissez-le.',
        { action: 'Rétablir', icon: 'rotate-ccw', run: () => _restoreRecordedMove(key, last), title: 'Remettre ce coup au répertoire et le rejouer' });
}

// Libellé « 4. Cxd4 » / « 4… Cxd4 » d'un coup de l'historique (avant qu'il soit défait).
function _plyLabelOf(m) {
    const ply = moveHistory.indexOf(m), mover = m.turnBefore, num = Math.floor(ply / 2) + 1;
    const san = _withEngineSnapshot(() => {
        board = m.boardBefore.slice(); turn = m.turnBefore;
        castlingRights = { ...m.castlingBefore }; enPassant = m.epBefore;
        return toAlgebraic(m.from, m.to, m.promo);
    });
    return `${num}${mover === 'w' ? '.' : '…'} ${formatSanText(san, mover)}`;
}

// « Rétablir » (après Annuler) : l'entrée revient de la corbeille et le coup est rejoué, avec un nouveau reçu.
// Seulement depuis la position où le coup avait été joué ; sinon, la corbeille reste le recours.
function _restoreRecordedMove(key, m) {
    if (gameMode !== 'play' || navCursor !== -1 || positionKey() !== key || openingDB[key]) {
        setStatus('Rétablissement impossible ici', 'info', 'Le coup reste dans la corbeille (30 jours).');
        return;
    }
    const item = loadTrash().find(it => it.rep === currentRepertoire && it.color === playerColor && it.data && it.data.entries && it.data.entries[key]);
    const res = item ? restoreTrashItem(item.id) : { ok: false };
    if (!res.ok) { setStatus('Rétablissement impossible', 'err', 'Le coup n\'est plus dans la corbeille.'); return; }
    loadDB();
    const entry = openingDB[key], ply = moveHistory.length, mover = turn;
    _commitMove(m.from, m.to, m.promo, key, null, null, null, true);
    _showReceipt(key, entry ? entry.san : toAlgebraic(m.from, m.to, m.promo), mover, ply);
}

function performUndo() {
    _receiptKey = null;
    const last       = moveHistory.pop();
    board            = last.boardBefore.slice();
    turn             = last.turnBefore;
    castlingRights   = { ...last.castlingBefore };
    enPassant        = last.epBefore;
    lastFrom         = moveHistory.length ? moveHistory[moveHistory.length - 1].from : -1;
    lastTo           = moveHistory.length ? moveHistory[moveHistory.length - 1].to   : -1;
    selected         = null; legalMoves = []; hintPiece = null;
    resetNavCursor();
    renderMoves();
    renderBoard();
}

// ─── RÉINITIALISATION ─────────────────────────────────────────────────────────

function resetGame() {
    _receiptKey = null;
    clearErrorFx();
    _resetHint();
    parseFEN(INIT_FEN);
    moveHistory      = [];
    selected         = null; legalMoves = [];
    lastFrom         = -1; lastTo = -1;
    hintPiece        = null;
    awaitingPromotion = null;
    resetNavCursor();
    renderMoves();
    if (playerColor === 'w') {
        setStatus('Nouvelle partie', 'info', 'Jouez votre premier coup (Blancs).');
    } else {
        setStatus('Nouvelle partie', 'info', 'Jouez le premier coup des Blancs (adversaire).');
    }
    renderBoard();
}

function applyMove(from, to, promo, newDbKey) {
    const san = toAlgebraic(from, to, promo);
    moveHistory.push({
        from, to, promo, san,
        boardBefore:    board.slice(),
        turnBefore:     turn,
        castlingBefore: { ...castlingRights },
        epBefore:       enPassant,
        newDbKey:       newDbKey || null
    });
    applyMoveRaw(from, to);
    if (promo) {
        board[to] = turn === 'w' ? promo.toUpperCase() : promo.toLowerCase();
    } else if (board[to] && board[to].toUpperCase() === 'P') {
        const r2 = Math.floor(to / 8);
        if (r2 === 7) board[to] = 'Q';
        if (r2 === 0) board[to] = 'q';
    }
    lastFrom = from; lastTo = to;
    turn = turn === 'w' ? 'b' : 'w';
    renderMoves();
}
