const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

function normalizeThemeSettings(settings = {}) {
    const transparentBackground = Boolean(settings.overlayTransparent);
    return {
        background: transparentBackground ? 'transparent' : (settings.overlayBackground || '#1f1f1f'),
        transparentBackground,
        text: settings.overlayText || '#ffffff',
        font: settings.overlayFont || 'ui-monospace',
        fontSize: `${normalizeFontSize(settings.overlayFontSize)}px`
    };
}

function normalizeFontSize(value) {
    const size = Number.parseFloat(value);
    if (!Number.isFinite(size) || size <= 0) return 48;
    return Math.min(Math.max(Math.round(size), 8), 1000);
}

class WebSocketServer {
    constructor(port, logger) {
        this.port = port;
        this.wss = null;
        this.logger = logger;
        this.clients = new Set(); // Initialize clients Set in constructor
        this.lastTimerState = null;
        
        // Load theme settings from file
        this.themeSettings = this.loadThemeSettings();

        this.initServer();
    }

    initServer() {
        // The overlay only reads timer state and theme; it never sends commands,
        // so small client messages are all that is needed.
        this.wss = new WebSocket.Server({ port: this.port, maxPayload: 4 * 1024 });

        this.wss.on('listening', () => {
            this.logger.info(`WebSocket server started on port ${this.port}`);
        });

        this.wss.on('error', (error) => {
            if (error.code === 'EADDRINUSE') {
                this.logger.error(`Port ${this.port} is already in use. The overlay will not receive timer updates until it is free.`);
            } else {
                this.logger.error('WebSocket Server Error:', error);
            }
        });

        this.wss.on('connection', (ws) => {
            this.clients.add(ws);
            this.logger.info(`New client connected. Total clients connected: ${this.clients.size}`);

            if (this.lastTimerState) {
                ws.send(JSON.stringify(this.lastTimerState));
            }

            ws.on('message', (message) => {
                try {
                    const data = JSON.parse(message);
                    if (data.type === 'getTheme') {
                        ws.send(JSON.stringify({
                            type: 'theme',
                            settings: this.themeSettings
                        }));
                    }
                } catch (error) {
                    this.logger.warn('Error parsing overlay message:', error);
                }
            });

            ws.on('close', () => {
                this.clients.delete(ws);
                this.logger.info(`Client disconnected. Total clients connected: ${this.clients.size}`);
            });

            ws.on('error', (error) => {
                this.logger.warn('WebSocket Client Error:', error);
                this.clients.delete(ws);
            });
        });
    }

    close() {
        for (const client of this.clients) {
            client.terminate();
        }
        this.clients.clear();
        if (this.wss) {
            this.wss.close(() => this.logger.info('WebSocket server closed'));
            this.wss = null;
        }
    }

    loadThemeSettings() {
        try {
            const themePath = path.join(app.getPath('userData'), 'theme_settings.json');
            if (fs.existsSync(themePath)) {
                const savedTheme = JSON.parse(fs.readFileSync(themePath, 'utf-8'));
                return {
                    background: savedTheme.background || '#1f1f1f',
                    transparentBackground: Boolean(savedTheme.transparentBackground),
                    text: savedTheme.text || '#ffffff',
                    font: savedTheme.font || 'ui-monospace',
                    fontSize: savedTheme.fontSize || '48px'
                };
            }
        } catch (error) {
            this.logger.error('Error loading theme settings:', error);
        }
        
        // Default theme settings
        return {
            background: '#1f1f1f',
            transparentBackground: false,
            text: '#ffffff',
            font: 'ui-monospace',
            fontSize: '48px'
        };
    }

    saveThemeSettings(settings) {
        try {
            const themePath = path.join(app.getPath('userData'), 'theme_settings.json');
            fs.writeFileSync(themePath, JSON.stringify(settings), 'utf-8');
        } catch (error) {
            this.logger.error('Error saving theme settings:', error);
        }
    }

    broadcastTimerState(timerState) {
        this.lastTimerState = timerState;
        this.clients.forEach(client => {
            if (client.readyState === WebSocket.OPEN) {
                client.send(JSON.stringify(timerState));
            }
        });
    }

    updateTheme(settings) {
        this.logger.info('Updating theme settings:', settings);
        // Directly use the settings object from the UI
        this.themeSettings = normalizeThemeSettings(settings);

        // Save theme settings to file
        this.saveThemeSettings(this.themeSettings);
        this.clients.forEach(client => {
            if (client.readyState === WebSocket.OPEN) {
                client.send(JSON.stringify({
                    type: 'theme',
                    settings: this.themeSettings
                }));
            }
        });
    }

    handleSettingsUpdate(settings) {
        // Check if theme-related settings are present
        if (settings.overlayBackground || 
            settings.overlayTransparent !== undefined ||
            settings.overlayText || 
            settings.overlayFont || 
            settings.overlayFontSize) {
            this.updateTheme(settings);
        }
    }
}

module.exports = WebSocketServer;
module.exports.normalizeThemeSettings = normalizeThemeSettings;
