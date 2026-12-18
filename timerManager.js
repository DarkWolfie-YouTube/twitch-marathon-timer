const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const WebSocketServer = require('./websocketServer');

const MAX_TIMER_SECONDS = 10 * 365 * 24 * 60 * 60;

function toSeconds(value) {
    const seconds = Math.round(Number(value));
    if (!Number.isFinite(seconds)) return null;
    return Math.min(Math.max(seconds, -MAX_TIMER_SECONDS), MAX_TIMER_SECONDS);
}

class TimerManager {
    constructor(logger) {
        this.logger = logger;
        this.timerState = {
            totalSeconds: 0,
            remainingSeconds: 0,
            isRunning: false,
            lastUpdated: Date.now()
        };
        this.timerInterval = null;
        this.endsAt = null;
        this.mainWindow = null;
        this.wsServer = new WebSocketServer(42069, logger);
        this.loadTimerState();
    }

    setMainWindow(window) {
        this.mainWindow = window;
        this.updateRendererTime();
    }

    loadTimerState() {
        try {
            const timerPath = path.join(app.getPath('userData'), 'timer_state.json');
            if (fs.existsSync(timerPath)) {
                const savedState = JSON.parse(fs.readFileSync(timerPath, 'utf-8'));
                this.timerState = {
                    totalSeconds: Math.max(0, toSeconds(savedState.totalSeconds) || 0),
                    remainingSeconds: Math.max(0, toSeconds(savedState.remainingSeconds) || 0),
                    isRunning: false, // Always start paused
                    lastUpdated: Date.now()
                };
                this.updateRendererTime();
            }
        } catch (error) {
            this.logger.error('Error loading timer state:', error);
        }
    }

    saveTimerState() {
        try {
            const timerPath = path.join(app.getPath('userData'), 'timer_state.json');
            this.timerState.lastUpdated = Date.now();
            fs.writeFileSync(timerPath, JSON.stringify(this.timerState), 'utf-8');
        } catch (error) {
            this.logger.error('Error saving timer state:', error);
        }
    }

    stopInterval() {
        clearInterval(this.timerInterval);
        this.timerInterval = null;
        this.endsAt = null;
    }

    setTime(value) {
        const seconds = toSeconds(value);
        if (seconds === null || seconds < 0) return;

        this.stopInterval();
        this.timerState.totalSeconds = seconds;
        this.timerState.remainingSeconds = seconds;
        this.timerState.isRunning = false;
        this.saveTimerState();
        this.updateRendererTime();
    }

    addTime(value) {
        const seconds = toSeconds(value);
        if (seconds === null || seconds === 0) return;

        this.timerState.remainingSeconds = Math.max(0, this.timerState.remainingSeconds + seconds);
        if (this.endsAt !== null) {
            this.endsAt += seconds * 1000;
        }
        this.saveTimerState();
        this.updateRendererTime();
    }

    startTimer() {
        if (this.timerState.isRunning || this.timerState.remainingSeconds <= 0) return;

        this.timerState.isRunning = true;
        // Count down against the wall clock so the timer does not drift.
        this.endsAt = Date.now() + this.timerState.remainingSeconds * 1000;
        this.timerInterval = setInterval(() => this.tick(), 250);
        this.saveTimerState();
        this.updateRendererTime();
    }

    tick() {
        const remaining = Math.max(0, Math.ceil((this.endsAt - Date.now()) / 1000));
        if (remaining !== this.timerState.remainingSeconds) {
            this.timerState.remainingSeconds = remaining;
            if (remaining <= 0) {
                this.pauseTimer();
                return;
            }
            this.updateRendererTime();
            this.saveTimerState();
        }
    }

    pauseTimer() {
        this.stopInterval();
        this.timerState.isRunning = false;
        this.saveTimerState();
        this.updateRendererTime();
    }

    resetTimer() {
        this.stopInterval();
        this.timerState.remainingSeconds = this.timerState.totalSeconds;
        this.timerState.isRunning = false;
        this.saveTimerState();
        this.updateRendererTime();
    }

    updateRendererTime() {
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            this.mainWindow.webContents.send('timer-update', {
                remainingSeconds: this.timerState.remainingSeconds,
                isRunning: this.timerState.isRunning
            });
        }
        this.wsServer.broadcastTimerState(this.timerState);
    }

    close() {
        this.pauseTimer();
        this.wsServer.close();
    }

    getState() {
        return this.timerState;
    }
}

module.exports = TimerManager;
