// 关卡生成器 + 几何判定（游戏与生成器共用同一套规则）。
// 棋盘使用固定的逻辑坐标 SIZE×SIZE，显示时再缩放。
// 保证有解：只有当程序真的为所有颜色找到一套互不交叉、绕开障碍的走法时，才出这一关。
(function (root) {
    'use strict';

    const SIZE   = 400;
    const LINE_W = 10;              // 线宽
    const NODE_R = 18;              // 节点半径
    const OTHER_GAP = LINE_W + 2;   // 不同颜色线条的最小中心距
    const NODE_GAP  = NODE_R + LINE_W / 2;  // 线与别色节点中心的最小距离
    const EDGE   = LINE_W / 2 + 1;  // 线与画框的最小距离

    // 节点只出现在中间区域，四周留出绕行通道
    const NODE_MIN = 64, NODE_MAX = SIZE - 72;

    // 参考走法比游戏判定宽松得多，手指画线才有余量
    const ROUTE_LINE_GAP = 22, ROUTE_NODE_GAP = 26, ROUTE_OBS_GAP = 11;

    // [颜色对数, 障碍数]
    const LEVELS = { 1: [3, 3], 2: [4, 4], 3: [5, 4], 4: [6, 5], 5: [7, 5] };

    // ── 几何 ──────────────────────────────────────────────────
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

    // 严格交叉（不含端点接触 / 共线）
    function segsCross(p1, p2, p3, p4) {
        const d1 = cross(p3, p4, p1), d2 = cross(p3, p4, p2);
        const d3 = cross(p1, p2, p3), d4 = cross(p1, p2, p4);
        return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
               ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
    }

    function ptSegDist(p, a, b) {
        const dx = b.x - a.x, dy = b.y - a.y;
        const len = dx * dx + dy * dy;
        const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
        return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
    }

    function segSegDist(p1, p2, p3, p4) {
        if (segsCross(p1, p2, p3, p4)) return 0;
        return Math.min(ptSegDist(p1, p3, p4), ptSegDist(p2, p3, p4),
                        ptSegDist(p3, p1, p2), ptSegDist(p4, p1, p2));
    }

    function inPolygon(p, pts) {
        let inside = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            const a = pts[i], b = pts[j];
            if ((a.y > p.y) !== (b.y > p.y) &&
                p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
        }
        return inside;
    }

    // 线段到障碍的距离（进入障碍内部为 0）；a、b 相同时即点到障碍距离
    function obstacleDist(o, a, b) {
        if (o.type === 'circle') return Math.max(0, ptSegDist({ x: o.cx, y: o.cy }, a, b) - o.r);
        if (inPolygon(a, o.pts) || inPolygon(b, o.pts)) return 0;
        let best = Infinity;
        for (let i = 0; i < o.pts.length; i++) {
            best = Math.min(best, segSegDist(a, b, o.pts[i], o.pts[(i + 1) % o.pts.length]));
        }
        return best;
    }

    // ── 随机障碍 ──────────────────────────────────────────────
    const rand = (lo, hi) => lo + Math.random() * (hi - lo);

    function shuffle(a) {
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [a[i], a[j]] = [a[j], a[i]];
        }
        return a;
    }

    function makeObstacle(type, cx, cy, s) {
        if (type === 'circle') return { type, cx, cy, r: s * 0.85 };
        const rot = rand(0, Math.PI * 2);
        const polar = (ang, r) => ({ x: cx + Math.cos(ang + rot) * r, y: cy + Math.sin(ang + rot) * r });
        let pts;
        if (type === 'triangle') {
            pts = [0, 1, 2].map(i => polar(i * Math.PI * 2 / 3 + rand(-0.25, 0.25), s * rand(1.1, 1.45)));
        } else if (type === 'rect') {
            const w = s * rand(1.0, 1.7), h = s * rand(0.35, 0.65);
            const a = Math.atan2(h, w), r = Math.hypot(w, h);
            pts = [a, Math.PI - a, Math.PI + a, -a].map(t => polar(t, r));
        } else {  // blob：任意形状（可能带凹角）
            const n = 6 + Math.floor(Math.random() * 4);
            pts = Array.from({ length: n }, (_, i) =>
                polar((i + rand(-0.3, 0.3)) * Math.PI * 2 / n, s * rand(0.55, 1.35)));
        }
        return { type, pts };
    }

    // ── 节点与障碍摆放 ────────────────────────────────────────
    const STEP = 8, ORIGIN = 16;
    const N = (SIZE - 2 * ORIGIN) / STEP + 1;          // 寻路网格 N×N
    const cellPos = i => ({ x: ORIGIN + (i % N) * STEP, y: ORIGIN + Math.floor(i / N) * STEP });
    const cellOf = p => Math.round((p.y - ORIGIN) / STEP) * N + Math.round((p.x - ORIGIN) / STEP);

    function placeNodes(count) {
        const nodes = [];
        for (let tries = 0; nodes.length < count && tries < 2000; tries++) {
            const p = cellPos(cellOf({ x: rand(NODE_MIN, NODE_MAX), y: rand(NODE_MIN, NODE_MAX) }));
            if (nodes.every(q => dist(p, q) >= 46)) nodes.push(p);
        }
        if (nodes.length < count) return null;
        const pairs = [];
        for (let i = 0; i < count; i += 2) {
            if (dist(nodes[i], nodes[i + 1]) < 90) return null;   // 同色两点不能太近
            pairs.push([nodes[i], nodes[i + 1]]);
        }
        return pairs;
    }

    function placeObstacles(pairs, count) {
        const nodes = pairs.flat(), obstacles = [];
        const types = shuffle(['circle', 'triangle', 'rect', 'blob']);
        const targets = shuffle(pairs.slice());
        for (let tries = 0; obstacles.length < count && tries < 300; tries++) {
            const k = obstacles.length;
            let cx, cy;
            if (k < targets.length && tries < 200) {       // 优先挡在某对节点的直线上
                const [a, b] = targets[k], t = rand(0.3, 0.7);
                cx = a.x + (b.x - a.x) * t + rand(-12, 12);
                cy = a.y + (b.y - a.y) * t + rand(-12, 12);
            } else {
                cx = rand(60, SIZE - 60);
                cy = rand(60, SIZE - 60);
            }
            const o = makeObstacle(types[k % types.length], cx, cy, rand(19, 30));
            const c = { x: cx, y: cy };
            if (nodes.some(n => obstacleDist(o, n, n) < 32)) continue;
            if (obstacles.some(q => obstacleDist(q, c, c) < 58)) continue;
            obstacles.push(o);
        }
        return obstacles.length === count ? obstacles : null;
    }

    // ── 寻路（A*，8 方向）─────────────────────────────────────
    const DIRS = [[1,0,1],[-1,0,1],[0,1,1],[0,-1,1],[1,1,1.414],[1,-1,1.414],[-1,1,1.414],[-1,-1,1.414]];

    function findPath(blocked, penalty, start, goal) {
        const g = new Float64Array(N * N).fill(Infinity);
        const prev = new Int32Array(N * N).fill(-1);
        const closed = new Uint8Array(N * N);
        const gp = cellPos(goal);
        const heap = [];                                   // [f, cell]
        const push = item => {
            let i = heap.push(item) - 1;
            while (i > 0 && heap[(i - 1) >> 1][0] > item[0]) { heap[i] = heap[(i - 1) >> 1]; i = (i - 1) >> 1; }
            heap[i] = item;
        };
        const pop = () => {
            const top = heap[0], last = heap.pop();
            if (heap.length) {
                let i = 0;
                for (;;) {
                    let c = 2 * i + 1;
                    if (c >= heap.length) break;
                    if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++;
                    if (heap[c][0] >= last[0]) break;
                    heap[i] = heap[c]; i = c;
                }
                heap[i] = last;
            }
            return top;
        };
        g[start] = 0;
        push([0, start]);
        while (heap.length) {
            const cur = pop()[1];
            if (cur === goal) {
                const path = [];
                for (let i = goal; i !== -1; i = prev[i]) path.push(cellPos(i));
                return path.reverse();
            }
            if (closed[cur]) continue;
            closed[cur] = 1;
            const x = cur % N, y = Math.floor(cur / N);
            for (const [dx, dy, cost] of DIRS) {
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
                const next = ny * N + nx;
                if (blocked[next] || closed[next]) continue;
                const total = g[cur] + cost * (1 + penalty[next]);
                if (total >= g[next]) continue;
                g[next] = total;
                prev[next] = cur;
                const p = cellPos(next);
                push([g[next] + dist(p, gp) / STEP, next]);
            }
        }
        return null;
    }

    // 拆线重布：某对节点走不通时允许它压过别的线（代价高），被压的线拆掉重走。
    // 全部线同时存在且保持间距时才算成功。
    function solve(pairs, obstacles) {
        const cells = Array.from({ length: N * N }, (_, i) => cellPos(i));
        const base = new Uint8Array(N * N);
        cells.forEach((p, i) => {
            if (obstacles.some(o => obstacleDist(o, p, p) < ROUTE_OBS_GAP)) base[i] = 1;
        });
        // 每对节点不可走的格子：障碍 + 别色节点周围
        const walls = pairs.map((_, idx) => base.map((v, i) =>
            v || pairs.some((pr, j) => j !== idx && pr.some(n => dist(cells[i], n) < ROUTE_NODE_GAP)) ? 1 : 0));
        const none = new Float64Array(N * N);
        const ends = pairs.map(pr => pr.map(cellOf));
        // 单独都走不通就直接放弃
        if (ends.some(([a, b], i) => !findPath(walls[i], none, a, b))) return null;

        const near = path => cells.map(p => path.some(q => dist(p, q) < ROUTE_LINE_GAP));
        const paths = [], zones = [];
        const history = new Float64Array(N * N);       // 反复争抢的格子越来越贵
        const queue = shuffle(pairs.map((_, i) => i));
        for (let step = 0; queue.length && step < pairs.length * 12; step++) {
            const idx = queue.shift();
            const penalty = history.slice();
            zones.forEach(z => z && z.forEach((v, i) => { if (v) penalty[i] += 25; }));
            const path = findPath(walls[idx], penalty, ...ends[idx]);
            if (!path) return null;
            zones.forEach((z, j) => {
                if (!z || !path.some(q => z[cellOf(q)])) return;
                path.forEach(q => { if (z[cellOf(q)]) history[cellOf(q)] += 3; });
                paths[j] = zones[j] = null;
                queue.push(j);
            });
            paths[idx] = path;
            zones[idx] = near(path);
        }
        return queue.length ? null : paths;
    }

    // ── 出题 ──────────────────────────────────────────────────
    function generate(level) {
        const [nPairs, nObs] = LEVELS[level] || LEVELS[1];
        const deadline = Date.now() + 4000;
        let failures = 0;                  // 布线失败越多，障碍适当减少（至少 2 个）
        while (Date.now() < deadline) {
            const pairs = placeNodes(nPairs * 2);
            if (!pairs) continue;
            const obstacles = placeObstacles(pairs, Math.max(2, nObs - Math.floor(failures / 8)));
            if (!obstacles) continue;
            // 至少一半的颜色不能直连，必须绕行
            const blockedPairs = pairs.filter(([a, b]) => obstacles.some(o => obstacleDist(o, a, b) < LINE_W / 2));
            if (blockedPairs.length < Math.min(obstacles.length, Math.ceil(nPairs / 2))) continue;
            const solution = solve(pairs, obstacles);
            if (solution) return { pairs, obstacles, solution };
            failures++;
        }
        return fallback(nPairs);
    }

    // 极端情况下的保底关卡：平行的直线对，显然有解
    function fallback(nPairs) {
        const pairs = Array.from({ length: nPairs }, (_, i) => {
            const y = NODE_MIN + i * (NODE_MAX - NODE_MIN) / (nPairs - 1);
            return [{ x: NODE_MIN, y }, { x: NODE_MAX, y }];
        });
        return { pairs, obstacles: [], solution: pairs.map(p => p.slice()), fallback: true };
    }

    const api = { SIZE, LINE_W, NODE_R, OTHER_GAP, NODE_GAP, EDGE, NODE_MIN, NODE_MAX, LEVELS,
                  dist, segsCross, ptSegDist, segSegDist, obstacleDist, generate };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.FlowGen = api;
})(this);
