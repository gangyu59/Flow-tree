document.addEventListener('DOMContentLoaded', () => {
    const canvas = document.getElementById('game-canvas');
    const ctx = canvas.getContext('2d');
    const startButton    = document.getElementById('start-button');
    const diffSlider     = document.getElementById('difficulty-slider');
    const diffLabel      = document.getElementById('difficulty-label');
    const messageDiv     = document.getElementById('message');
    const moveCounterEl  = document.getElementById('move-counter');
    const pipeCounterEl  = document.getElementById('pipe-counter');
    const rulesButton    = document.getElementById('rules-button');
    const modal          = document.getElementById('rules-modal');
    const closeButton    = document.querySelector('.close-button');

    // ── Constants ────────────────────────────────────────────────────────────
    const { SIZE, LINE_W, NODE_R, OTHER_GAP, NODE_GAP, EDGE,
            dist, segsCross, ptSegDist, segSegDist, obstacleDist, generate } = window.FlowGen;
    const DIFFICULTIES  = ['超易', '较易', '中等', '较难', '超难'];
    const SNAP_R        = 30;      // snap-to-node radius
    const MIN_STEP      = 5;       // min distance between recorded path points

    const PALETTE = [
        ['#ff4757', '#ff6b81'],
        ['#2ed573', '#7bed9f'],
        ['#1e90ff', '#70a1ff'],
        ['#ffa502', '#ffc048'],
        ['#a29bfe', '#d7d0fc'],
        ['#fd79a8', '#fdacc5'],
        ['#00cec9', '#81ecec'],
        ['#fdcb6e', '#ffeaa7'],
    ];

    // ── State ────────────────────────────────────────────────────────────────
    let nodes     = [];    // { id, colorIdx, fx, fy, x, y }
    let lines     = {};    // colorIdx → { points:[{x,y},...], complete:bool }
    let dragging  = null;  // { colorIdx, startNodeId }
    let doneCount = 0;
    let totalPairs = 0;
    let strokeCount = 0;   // completed strokes (stat shown as 步数)
    let obstacles = [];
    let isGameActive = true;

    // ── Canvas sizing ────────────────────────────────────────────────────────
    // 游戏逻辑始终用 SIZE×SIZE 坐标，缩放窗口只改变显示大小，已画的线不会错位
    function resizeCanvas() {
        const css = Math.min(window.innerWidth * 0.92, window.innerHeight * 0.55, 460);
        const dpr = window.devicePixelRatio || 1;
        canvas.style.width = canvas.style.height = css + 'px';
        canvas.width = canvas.height = Math.round(css * dpr);
        ctx.setTransform(canvas.width / SIZE, 0, 0, canvas.width / SIZE, 0, 0);
        drawBoard();
    }

    // ── Game init ─────────────────────────────────────────────────────────────
    function initGame() {
        const puzzle = generate(parseInt(diffSlider.value));
        obstacles = puzzle.obstacles;
        nodes = [];
        lines = {};
        dragging   = null;
        doneCount  = 0;
        strokeCount = 0;
        totalPairs = puzzle.pairs.length;

        puzzle.pairs.forEach((pair, cidx) => {
            pair.forEach((p, k) => nodes.push({ id: cidx * 2 + k, colorIdx: cidx, x: p.x, y: p.y }));
            lines[cidx] = { points: [], complete: false };
        });
    }

    // ── Collision detection ───────────────────────────────────────────────────
    // Returns true if the segment newA→newB would cross or overlap an existing line.
    function wouldCollide(newA, newB) {
        // 障碍物、别色节点
        if (obstacles.some(o => obstacleDist(o, newA, newB) < LINE_W / 2)) return true;
        if (dragging && nodes.some(n => n.colorIdx !== dragging.colorIdx &&
                                        ptSegDist(n, newA, newB) < NODE_GAP)) return true;

        for (const [cidxStr, line] of Object.entries(lines)) {
            const cidx = parseInt(cidxStr);
            const pts  = line.points;
            if (pts.length < 2) continue;

            const isSelf = dragging && cidx === dragging.colorIdx;

            // For own line, skip the last several segments to avoid false positives
            // right at the drawing tip (adjacent segments share an endpoint).
            // For other-color lines, check all segments.
            const skipTail = isSelf ? 6 : 0;
            const limit    = pts.length - 1 - skipTail;

            for (let i = 0; i < limit; i++) {
                const segA = pts[i], segB = pts[i + 1];
                if (dist(segA, segB) < 1) continue;

                if (isSelf) {
                    // Own line: only block strict crossing (allows tight curves)
                    if (segsCross(newA, newB, segA, segB)) return true;
                } else {
                    // Other color: block crossing AND close approach (visual overlap)
                    if (segSegDist(newA, newB, segA, segB) < OTHER_GAP) return true;
                }
            }
        }
        return false;
    }

    // ── Canvas coordinate helper ──────────────────────────────────────────────
    function toCanvas(clientX, clientY) {
        const rect = canvas.getBoundingClientRect();
        return { x: (clientX - rect.left) * SIZE / rect.width, y: (clientY - rect.top) * SIZE / rect.height };
    }

    function clampToCanvas(p) {
        return {
            x: Math.max(EDGE, Math.min(SIZE - EDGE, p.x)),
            y: Math.max(EDGE, Math.min(SIZE - EDGE, p.y)),
        };
    }

    function nearestNode(pos, colorIdx = null) {
        let best = null, bestDist = SNAP_R;
        nodes.forEach(n => {
            if (colorIdx !== null && n.colorIdx !== colorIdx) return;
            const d = dist(pos, n);
            if (d < bestDist) { bestDist = d; best = n; }
        });
        return best;
    }

    // ── Drag handlers ─────────────────────────────────────────────────────────
    function onStart(clientX, clientY) {
        if (!isGameActive) return;
        const pos  = toCanvas(clientX, clientY);
        const node = nearestNode(pos);
        if (!node) return;

        const cidx = node.colorIdx;
        // Clear previous line for this color (whether complete or partial)
        if (lines[cidx].complete) doneCount--;
        lines[cidx] = { points: [{ x: node.x, y: node.y }], complete: false };
        dragging = { colorIdx: cidx, startNodeId: node.id };
        updateStats();
        drawBoard();
    }

    function onMove(clientX, clientY) {
        if (!dragging) return;
        const raw  = toCanvas(clientX, clientY);
        const pos  = clampToCanvas(raw);
        const line = lines[dragging.colorIdx];
        const last = line.points[line.points.length - 1];

        if (dist(pos, last) < MIN_STEP) return;

        // Check if we've reached the destination node (snap-to-complete)
        const destNode = nodes.find(
            n => n.colorIdx === dragging.colorIdx && n.id !== dragging.startNodeId
        );
        if (destNode && dist(pos, destNode) < SNAP_R) {
            const snapPt = { x: destNode.x, y: destNode.y };
            // Final segment collision check before snapping; if blocked, keep drawing
            if (!wouldCollide(last, snapPt)) {
                line.points.push(snapPt);
                line.complete = true;
                doneCount++;
                strokeCount++;
                dragging = null;
                updateStats();
                drawBoard();
                checkWin();
                return;
            }
        }

        // 分小步前进，快速划动时线会停在障碍边缘，而不是整段丢掉
        const steps = Math.ceil(dist(last, pos) / MIN_STEP);
        let tip = last;
        for (let i = 1; i <= steps; i++) {
            const next = { x: last.x + (pos.x - last.x) * i / steps,
                           y: last.y + (pos.y - last.y) * i / steps };
            if (wouldCollide(tip, next)) break;   // blocked — don't extend
            line.points.push(next);
            tip = next;
        }
        drawBoard();
    }

    function onEnd() {
        if (!dragging) return;
        const line = lines[dragging.colorIdx];
        // Erase incomplete path so player starts fresh from the node
        if (!line.complete) {
            lines[dragging.colorIdx] = { points: [], complete: false };
        }
        dragging = null;
        updateStats();
        drawBoard();
    }

    // ── Drawing ───────────────────────────────────────────────────────────────
    function drawBoard() {
        ctx.clearRect(0, 0, SIZE, SIZE);
        drawBg();
        drawObstacles();
        drawAllLines();
        drawNodes();
    }

    function drawBg() {
        ctx.fillStyle = '#0d1b2a';
        ctx.beginPath();
        rrect(0, 0, SIZE, SIZE, 12);
        ctx.fill();
    }

    function rrect(x, y, w, h, r) {
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y,     x + w, y + r,     r);
        ctx.lineTo(x + w, y + h - r); ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
        ctx.lineTo(x + r, y + h); ctx.arcTo(x,     y + h, x,     y + h - r, r);
        ctx.lineTo(x,     y + r); ctx.arcTo(x,     y,     x + r, y,         r);
        ctx.closePath();
    }

    function drawObstacles() {
        ctx.save();
        ctx.fillStyle   = '#46586e';
        ctx.strokeStyle = '#8ea4bd';
        ctx.lineWidth   = 2;
        ctx.lineJoin    = 'round';
        obstacles.forEach(o => {
            ctx.beginPath();
            if (o.type === 'circle') {
                ctx.arc(o.cx, o.cy, o.r, 0, Math.PI * 2);
            } else {
                o.pts.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
                ctx.closePath();
            }
            ctx.fill();
            ctx.stroke();
        });
        ctx.restore();
    }

    function drawAllLines() {
        for (const [cidxStr, line] of Object.entries(lines)) {
            const pts = line.points;
            if (pts.length < 2) continue;
            const cidx = parseInt(cidxStr);
            const [fill, glow] = PALETTE[cidx % PALETTE.length];

            ctx.save();
            ctx.shadowColor = glow;
            ctx.shadowBlur  = 10;
            ctx.strokeStyle = fill;
            ctx.lineWidth   = LINE_W;
            ctx.lineCap     = 'round';
            ctx.lineJoin    = 'round';

            // Draw as smooth quadratic bezier spline
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            for (let i = 1; i < pts.length - 1; i++) {
                const mx = (pts[i].x + pts[i + 1].x) / 2;
                const my = (pts[i].y + pts[i + 1].y) / 2;
                ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
            }
            ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
            ctx.stroke();
            ctx.restore();
        }
    }

    function drawNodes() {
        nodes.forEach(n => {
            const [fill, glow] = PALETTE[n.colorIdx % PALETTE.length];
            const cx = n.x, cy = n.y, r = NODE_R;

            ctx.save();
            ctx.shadowColor = glow;
            ctx.shadowBlur  = 18;

            // Outer halo
            ctx.beginPath();
            ctx.arc(cx, cy, r + 4, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(255,255,255,0.12)';
            ctx.fill();

            // Main dot
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fillStyle = fill;
            ctx.fill();

            // Shine
            ctx.beginPath();
            ctx.arc(cx - r * 0.28, cy - r * 0.28, r * 0.30, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(255,255,255,0.45)';
            ctx.fill();

            ctx.restore();
        });
    }

    // ── Stats & win ───────────────────────────────────────────────────────────
    function updateStats() {
        moveCounterEl.textContent = strokeCount;
        pipeCounterEl.textContent = doneCount + ' / ' + totalPairs;
    }

    function checkWin() {
        if (doneCount === totalPairs) {
            isGameActive = false;
            messageDiv.className = 'win';
            messageDiv.textContent = `🎉 恭喜！${strokeCount} 笔完成！`;
        }
    }

    // ── Event wiring ──────────────────────────────────────────────────────────
    canvas.addEventListener('mousedown',  e => onStart(e.clientX, e.clientY));
    canvas.addEventListener('mousemove',  e => onMove(e.clientX, e.clientY));
    canvas.addEventListener('mouseup',    () => onEnd());
    canvas.addEventListener('mouseleave', () => onEnd());

    canvas.addEventListener('touchstart', e => { e.preventDefault(); onStart(e.touches[0].clientX, e.touches[0].clientY); }, { passive: false });
    canvas.addEventListener('touchmove',  e => { e.preventDefault(); onMove(e.touches[0].clientX,  e.touches[0].clientY);  }, { passive: false });
    canvas.addEventListener('touchend',   e => { e.preventDefault(); onEnd(); }, { passive: false });
    canvas.addEventListener('touchcancel', () => onEnd());

    diffSlider.addEventListener('input', e => {
        diffLabel.textContent = DIFFICULTIES[parseInt(e.target.value) - 1];
    });

    startButton.addEventListener('click', () => {
        isGameActive = true;
        messageDiv.textContent = '';
        messageDiv.className = '';
        initGame();
        resizeCanvas();
        updateStats();
    });

    rulesButton.addEventListener('click',  () => modal.classList.add('active'));
    closeButton.addEventListener('click',  () => modal.classList.remove('active'));
    window.addEventListener('click', e => { if (e.target === modal) modal.classList.remove('active'); });
    window.addEventListener('resize', resizeCanvas);

    // ── Boot ──────────────────────────────────────────────────────────────────
    diffLabel.textContent = DIFFICULTIES[0];
    initGame();
    resizeCanvas();
    updateStats();
});
