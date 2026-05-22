type Phase = "work" | "short-break" | "long-break";

interface Config {
    work: number;
    shortBreak: number;
    longBreak: number;
    cyclesBeforeLong: number;
}

const DEFAULT_CONFIG: Config = {
    work: 25,
    shortBreak: 5,
    longBreak: 15,
    cyclesBeforeLong: 4,
};

const PHASE_LABELS: Record<Phase, string> = {
    work: "Trabajo",
    "short-break": "Descanso corto",
    "long-break": "Descanso largo",
};

function clampMinutes(value: number): number | null {
    if (isNaN(value) || value < 1 || value > 90) return null;
    return value;
}

function parseAttr(value: string | null): number | null {
    if (value === null) return null;
    return clampMinutes(parseInt(value, 10));
}

function pad(n: number): string {
    return String(n).padStart(2, "0");
}

function formatTime(seconds: number): string {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${pad(m)}:${pad(s)}`;
}

class PomoTimer extends HTMLElement {
    static observedAttributes = [
        "work",
        "short-break",
        "long-break",
        "cycles-before-long",
        "autoplay",
        "muted",
    ];

    private shadow: ShadowRoot;
    private intervalId: number | null = null;
    private remaining: number = 0;
    private endTime: number = 0;
    private phase: Phase = "work";
    private cycleCount: number = 0;
    private running: boolean = false;
    private isMuted: boolean = false;
    private config: Config = { ...DEFAULT_CONFIG };
    private pendingConfig: Partial<Config> = {};
    private originalTitle: string = "";
    private visibilityHandler: () => void;

    constructor() {
        super();
        this.shadow = this.attachShadow({ mode: "open" });
        this.visibilityHandler = () => this.handleVisibilityChange();
    }

    connectedCallback(): void {
        this.originalTitle = document.title;
        this.isMuted = this.hasAttribute("muted");
        this.applyAttributeConfig();
        this.remaining = this.config.work * 60;
        this.render();
        document.addEventListener("visibilitychange", this.visibilityHandler);

        if (this.hasAttribute("autoplay")) {
            this.start();
        }
    }

    disconnectedCallback(): void {
        this.clearInterval();
        document.removeEventListener(
            "visibilitychange",
            this.visibilityHandler,
        );
        document.title = this.originalTitle;
    }

    attributeChangedCallback(
        name: string,
        oldVal: string | null,
        newVal: string | null,
    ): void {
        if (oldVal === newVal) return;

        if (name === "muted") {
            this.isMuted = newVal !== null;
            this.updateMuteButton();
            return;
        }

        if (name === "autoplay") return;

        // Config changes are queued and applied on next cycle transition
        const parsed = parseAttr(newVal);
        if (parsed === null) return;

        switch (name) {
            case "work":
                this.pendingConfig.work = parsed;
                break;
            case "short-break":
                this.pendingConfig.shortBreak = parsed;
                break;
            case "long-break":
                this.pendingConfig.longBreak = parsed;
                break;
            case "cycles-before-long":
                this.pendingConfig.cyclesBeforeLong = parsed;
                break;
        }

        this.emit("config-changed", { attribute: name, value: parsed });
    }

    // ── Public API ────────────────────────────────────────────────────────────

    start(): void {
        if (this.running) return;
        this.running = true;
        this.endTime = Date.now() + this.remaining * 1000;
        this.intervalId = window.setInterval(() => this.tick(), 200);
        this.updateDisplay();
        this.updatePlayButton();
        this.emit("start", { phase: this.phase, remaining: this.remaining });
    }

    pause(): void {
        if (!this.running) return;
        this.running = false;
        this.clearInterval();
        // Recalculate remaining at pause time for accuracy
        this.remaining = Math.max(
            0,
            Math.round((this.endTime - Date.now()) / 1000),
        );
        this.updateTabTitle(false);
        this.updatePlayButton();
        this.emit("pause", { phase: this.phase, remaining: this.remaining });
    }

    reset(): void {
        const wasRunning = this.running;
        if (wasRunning) {
            this.running = false;
            this.clearInterval();
        }
        this.remaining = this.phaseDuration(this.phase) * 60;
        this.updateDisplay();
        this.updateTabTitle(false);
        this.updatePlayButton();
        this.emit("reset", { phase: this.phase });
        // Resume if was running
        if (wasRunning) {
            this.start();
        }
    }

    skip(): void {
        const wasWork = this.phase === "work";
        if (wasWork) this.cycleCount++;
        this.clearInterval();
        this.running = false;
        this.transitionToNextCycle();
    }

    // ── Timer logic ───────────────────────────────────────────────────────────

    private tick(): void {
        this.remaining = Math.max(
            0,
            Math.round((this.endTime - Date.now()) / 1000),
        );
        this.updateDisplay();
        this.updateTabTitle(true);

        if (this.remaining <= 0) {
            this.clearInterval();
            this.running = false;
            this.onCycleComplete();
        }
    }

    private onCycleComplete(): void {
        if (this.phase === "work") this.cycleCount++;
        const notifyType = this.phase === "work" ? "work-end" : "break-end";
        this.playSound(notifyType);
        this.emit("cycle-complete", {
            phase: this.phase,
            cycleCount: this.cycleCount,
        });
        this.transitionToNextCycle();
    }

    private transitionToNextCycle(): void {
        // Apply pending config before transitioning
        if (Object.keys(this.pendingConfig).length > 0) {
            this.config = { ...this.config, ...this.pendingConfig };
            this.pendingConfig = {};
        }

        const prevPhase = this.phase;
        if (prevPhase === "work") {
            this.phase =
                this.cycleCount % this.config.cyclesBeforeLong === 0
                    ? "long-break"
                    : "short-break";
        } else {
            this.phase = "work";
        }

        this.remaining = this.phaseDuration(this.phase) * 60;
        this.updateTabTitle(false);
        this.render();

        if (this.hasAttribute("autoplay")) {
            this.start();
        }
    }

    private phaseDuration(phase: Phase): number {
        switch (phase) {
            case "work":
                return this.config.work;
            case "short-break":
                return this.config.shortBreak;
            case "long-break":
                return this.config.longBreak;
        }
    }

    private handleVisibilityChange(): void {
        if (!this.running) return;

        if (document.hidden) {
            // Suspend interval; endTime is already set correctly
            this.clearInterval();
        } else {
            // Recalculate remaining based on wall clock
            this.remaining = Math.max(
                0,
                Math.round((this.endTime - Date.now()) / 1000),
            );
            if (this.remaining <= 0) {
                this.onCycleComplete();
            } else {
                this.intervalId = window.setInterval(() => this.tick(), 200);
                this.updateDisplay();
            }
        }
    }

    private clearInterval(): void {
        if (this.intervalId !== null) {
            window.clearInterval(this.intervalId);
            this.intervalId = null;
        }
    }

    // ── Audio ─────────────────────────────────────────────────────────────────

    private playSound(type: "work-end" | "break-end"): void {
        if (this.isMuted) return;
        try {
            const ctx = new AudioContext();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.frequency.value = type === "work-end" ? 880 : 440;
            osc.type = "sine";
            gain.gain.setValueAtTime(0.3, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(
                0.001,
                ctx.currentTime + 0.8,
            );
            osc.start();
            osc.stop(ctx.currentTime + 0.8);
        } catch {
            // AudioContext may be blocked before user gesture; fail silently
        }
    }

    // ── Custom Events ─────────────────────────────────────────────────────────

    private emit(name: string, detail: object): void {
        this.dispatchEvent(
            new CustomEvent(`pomotimer:${name}`, {
                bubbles: true,
                composed: true,
                detail,
            }),
        );
    }

    // ── Tab title ─────────────────────────────────────────────────────────────

    private updateTabTitle(running: boolean): void {
        if (running) {
            document.title = `${formatTime(this.remaining)} — ${PHASE_LABELS[this.phase]} | ${this.originalTitle}`;
        } else {
            document.title = this.originalTitle;
        }
    }

    // ── Config helpers ────────────────────────────────────────────────────────

    private applyAttributeConfig(): void {
        const w = parseAttr(this.getAttribute("work"));
        const sb = parseAttr(this.getAttribute("short-break"));
        const lb = parseAttr(this.getAttribute("long-break"));
        const cl = parseAttr(this.getAttribute("cycles-before-long"));
        if (w !== null) this.config.work = w;
        if (sb !== null) this.config.shortBreak = sb;
        if (lb !== null) this.config.longBreak = lb;
        if (cl !== null) this.config.cyclesBeforeLong = cl;
    }

    // ── Rendering ─────────────────────────────────────────────────────────────

    private render(): void {
        this.shadow.innerHTML = `
      <style>
        :host {
          --pt-bg: #1a1a1a;
          --pt-text: #f0f0f0;
          --pt-accent-work: #e63946;
          --pt-accent-break: #2a9d8f;
          --pt-radius: 12px;
          --pt-font: monospace;
          display: block;
        }

        .widget {
          background: var(--pt-bg);
          color: var(--pt-text);
          border-radius: var(--pt-radius);
          padding: 2rem 2.5rem;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 1rem;
          min-width: 260px;
          font-family: var(--pt-font);
          border: 2px solid var(--pt-accent);
          transition: border-color 0.4s ease;
        }

        :host([data-phase="work"]) .widget,
        .widget[data-phase="work"]    { --pt-accent: var(--pt-accent-work); }
        .widget[data-phase="short-break"],
        .widget[data-phase="long-break"] { --pt-accent: var(--pt-accent-break); }

        .phase-label {
          font-size: 0.85rem;
          text-transform: uppercase;
          letter-spacing: 0.12em;
          opacity: 0.7;
          color: var(--pt-accent);
        }

        .display {
          font-size: 3.5rem;
          font-weight: bold;
          letter-spacing: 0.05em;
          line-height: 1;
          color: var(--pt-text);
        }

        .cycle-count {
          font-size: 0.8rem;
          opacity: 0.55;
        }

        .controls {
          display: flex;
          gap: 0.6rem;
          margin-top: 0.25rem;
        }

        button {
          background: transparent;
          border: 1.5px solid var(--pt-accent);
          color: var(--pt-text);
          border-radius: 6px;
          padding: 0.45rem 1rem;
          font-family: var(--pt-font);
          font-size: 0.85rem;
          cursor: pointer;
          transition: background 0.15s ease, opacity 0.15s ease;
          min-width: 2.4rem;
        }

        button:hover { background: rgba(255,255,255,0.07); }
        button:focus-visible {
          outline: 2px solid var(--pt-accent);
          outline-offset: 2px;
        }

        .btn-play {
          background: var(--pt-accent);
          color: #fff;
          border-color: transparent;
          padding: 0.45rem 1.4rem;
          font-weight: bold;
        }

        .btn-play:hover { opacity: 0.85; }

        .btn-mute { opacity: 0.6; font-size: 1rem; padding: 0.45rem 0.7rem; }
        .btn-mute.muted { opacity: 0.35; }

        .config-panel {
          width: 100%;
          border-top: 1px solid rgba(255,255,255,0.08);
          padding-top: 0.75rem;
          display: none;
          flex-direction: column;
          gap: 0.5rem;
        }

        .config-panel.open { display: flex; }

        .config-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 0.5rem;
          font-size: 0.8rem;
          opacity: 0.8;
        }

        .config-row label { flex: 1; }

        .config-row input[type="number"] {
          width: 4rem;
          background: rgba(255,255,255,0.07);
          border: 1px solid rgba(255,255,255,0.15);
          border-radius: 4px;
          color: var(--pt-text);
          font-family: var(--pt-font);
          font-size: 0.85rem;
          padding: 0.2rem 0.4rem;
          text-align: center;
        }

        .config-row input:focus {
          outline: 1px solid var(--pt-accent);
        }

        .btn-config {
          font-size: 0.75rem;
          opacity: 0.5;
          border-color: transparent;
          padding: 0.3rem 0.6rem;
        }

        .btn-config:hover { opacity: 0.8; }
      </style>

      <div class="widget" data-phase="${this.phase}" role="region" aria-label="Pomodoro Timer">
        <div class="phase-label" aria-label="Fase: ${PHASE_LABELS[this.phase]}">${PHASE_LABELS[this.phase]}</div>

        <div
          class="display"
          role="timer"
          aria-live="polite"
          aria-label="Tiempo restante: ${formatTime(this.remaining)}"
          id="display"
        >${formatTime(this.remaining)}</div>

        <div class="cycle-count" aria-label="Pomodoros completados: ${this.cycleCount}">
          🍅 × ${this.cycleCount}
        </div>

        <div class="controls" role="group" aria-label="Controles del temporizador">
          <button
            class="btn-play"
            id="btn-play"
            aria-pressed="${this.running}"
            aria-label="${this.running ? "Pausar" : "Iniciar"}"
          >${this.running ? "Pausar" : "Iniciar"}</button>

          <button id="btn-reset" aria-label="Reiniciar ciclo">↺</button>
          <button id="btn-skip"  aria-label="Saltar al siguiente ciclo">⏭</button>
          <button
            class="btn-mute${this.isMuted ? " muted" : ""}"
            id="btn-mute"
            aria-label="${this.isMuted ? "Activar sonido" : "Silenciar"}"
            aria-pressed="${this.isMuted}"
          >${this.isMuted ? "🔇" : "🔔"}</button>
          <button class="btn-config" id="btn-config" aria-label="Configuración" aria-expanded="false">⚙</button>
        </div>

        <div class="config-panel" id="config-panel" aria-label="Panel de configuración">
          <div class="config-row">
            <label for="inp-work">Trabajo (min)</label>
            <input type="number" id="inp-work" min="1" max="90" value="${this.config.work}" aria-label="Duración de trabajo en minutos">
          </div>
          <div class="config-row">
            <label for="inp-short">Descanso corto (min)</label>
            <input type="number" id="inp-short" min="1" max="90" value="${this.config.shortBreak}" aria-label="Duración de descanso corto en minutos">
          </div>
          <div class="config-row">
            <label for="inp-long">Descanso largo (min)</label>
            <input type="number" id="inp-long" min="1" max="90" value="${this.config.longBreak}" aria-label="Duración de descanso largo en minutos">
          </div>
          <div class="config-row">
            <label for="inp-cycles">Ciclos antes del largo</label>
            <input type="number" id="inp-cycles" min="1" max="20" value="${this.config.cyclesBeforeLong}" aria-label="Ciclos de trabajo antes del descanso largo">
          </div>
        </div>
      </div>
    `;

        this.bindEvents();
    }

    private bindEvents(): void {
        const btnPlay = this.shadow.getElementById("btn-play")!;
        const btnReset = this.shadow.getElementById("btn-reset")!;
        const btnSkip = this.shadow.getElementById("btn-skip")!;
        const btnMute = this.shadow.getElementById("btn-mute")!;
        const btnConfig = this.shadow.getElementById("btn-config")!;
        const panel = this.shadow.getElementById("config-panel")!;

        btnPlay.addEventListener("click", () =>
            this.running ? this.pause() : this.start(),
        );
        btnReset.addEventListener("click", () => this.reset());
        btnSkip.addEventListener("click", () => this.skip());
        btnMute.addEventListener("click", () => this.toggleMute());
        btnConfig.addEventListener("click", () => {
            const open = panel.classList.toggle("open");
            btnConfig.setAttribute("aria-expanded", String(open));
        });

        // Config inputs — apply as pending config (effective next cycle)
        this.shadow
            .getElementById("inp-work")!
            .addEventListener("change", (e) => {
                const v = clampMinutes(
                    parseInt((e.target as HTMLInputElement).value, 10),
                );
                if (v !== null) this.pendingConfig.work = v;
            });
        this.shadow
            .getElementById("inp-short")!
            .addEventListener("change", (e) => {
                const v = clampMinutes(
                    parseInt((e.target as HTMLInputElement).value, 10),
                );
                if (v !== null) this.pendingConfig.shortBreak = v;
            });
        this.shadow
            .getElementById("inp-long")!
            .addEventListener("change", (e) => {
                const v = clampMinutes(
                    parseInt((e.target as HTMLInputElement).value, 10),
                );
                if (v !== null) this.pendingConfig.longBreak = v;
            });
        this.shadow
            .getElementById("inp-cycles")!
            .addEventListener("change", (e) => {
                const v = clampMinutes(
                    parseInt((e.target as HTMLInputElement).value, 10),
                );
                if (v !== null) this.pendingConfig.cyclesBeforeLong = v;
            });

        // Keyboard shortcuts — listen on the widget element inside shadow
        const widget = this.shadow.querySelector(".widget") as HTMLElement;
        widget.setAttribute("tabindex", "0");
        widget.addEventListener("keydown", (e: KeyboardEvent) => {
            if ((e.target as HTMLElement).tagName === "INPUT") return;
            switch (e.key) {
                case " ":
                    e.preventDefault();
                    this.running ? this.pause() : this.start();
                    break;
                case "r":
                case "R":
                    this.reset();
                    break;
                case "n":
                case "N":
                    this.skip();
                    break;
                case "m":
                case "M":
                    this.toggleMute();
                    break;
            }
        });
    }

    // ── Partial DOM updates (no full re-render) ───────────────────────────────

    private updateDisplay(): void {
        const el = this.shadow.getElementById("display");
        if (!el) return;
        const text = formatTime(this.remaining);
        el.textContent = text;
        el.setAttribute("aria-label", `Tiempo restante: ${text}`);
    }

    private updatePlayButton(): void {
        const btn = this.shadow.getElementById("btn-play");
        if (!btn) return;
        btn.textContent = this.running ? "Pausar" : "Iniciar";
        btn.setAttribute("aria-label", this.running ? "Pausar" : "Iniciar");
        btn.setAttribute("aria-pressed", String(this.running));
    }

    private updateMuteButton(): void {
        const btn = this.shadow.getElementById("btn-mute");
        if (!btn) return;
        btn.textContent = this.isMuted ? "🔇" : "🔔";
        btn.setAttribute(
            "aria-label",
            this.isMuted ? "Activar sonido" : "Silenciar",
        );
        btn.setAttribute("aria-pressed", String(this.isMuted));
        btn.classList.toggle("muted", this.isMuted);
    }

    private toggleMute(): void {
        this.isMuted = !this.isMuted;
        if (this.isMuted) {
            this.setAttribute("muted", "");
        } else {
            this.removeAttribute("muted");
        }
        this.updateMuteButton();
    }
}

customElements.define("pomo-timer", PomoTimer);
