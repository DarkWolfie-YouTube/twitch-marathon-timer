const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const TWITCH_CLIENT_ID = 'zgq7tnjrd473cvia9xb2bn5s1v41i3';
const EVENTSUB_URL = 'wss://eventsub.wss.twitch.tv/ws';
const MAX_SEEN_MESSAGES = 500;

const DEFAULT_TIMER_SETTINGS = {
    bitsTimeIncrement: 0.01,
    tier1SubTime: 5,
    tier2SubTime: 10,
    tier3SubTime: 15
};

const TIER_SETTING = {
    '1000': 'tier1SubTime',
    '2000': 'tier2SubTime',
    '3000': 'tier3SubTime'
};

function displayName(event) {
    if (event.is_anonymous || !event.user_name) return 'Anonymous';
    return event.user_name;
}

class EventSubClient {
    constructor(logger) {
        this.logger = logger;
        this.ws = null;
        this.isConnected = false;
        this.mainWindow = null;
        this.sessionId = null;
        this.subscriptions = new Set();
        this.seenMessageIds = new Set();
        this.reconnectAttempts = 0;
        this.maxReconnectAttempts = 5;
        this.reconnectDelay = 1000;
        this.reconnectTimer = null;
        this.closedByUser = false;
        this.accessToken = null;
        this.broadcasterId = null;
        this.timerSettings = { ...DEFAULT_TIMER_SETTINGS };

        const settingsPath = path.join(app.getPath('userData'), 'timer_settings.json');
        if (fs.existsSync(settingsPath)) {
            try {
                this.updateSettings(JSON.parse(fs.readFileSync(settingsPath, 'utf-8')));
            } catch (error) {
                this.logger.warn('Unable to load timer settings for EventSub:', error);
            }
        }
    }

    connect(mainWindow) {
        this.mainWindow = mainWindow;
        this.closedByUser = false;
        this.openSocket(EVENTSUB_URL, false);
    }

    /**
     * Opens a socket to Twitch. On a session_reconnect the old socket stays
     * open until the new one is welcomed, as Twitch requires, and existing
     * subscriptions carry over so they are not created again.
     */
    openSocket(url, isSessionReconnect) {
        let ws;
        try {
            ws = new WebSocket(url);
        } catch (error) {
            this.logger.error('Error connecting to EventSub:', error);
            this.isConnected = false;
            this.attemptReconnect();
            return;
        }

        const previous = this.ws;
        if (!isSessionReconnect) {
            this.ws = ws;
        }

        ws.on('open', () => {
            this.logger.info(isSessionReconnect
                ? 'Reconnected to Twitch EventSub WebSocket'
                : 'Connected to EventSub WebSocket server');
        });

        ws.on('message', (data) => {
            let message;
            try {
                message = JSON.parse(data);
            } catch (error) {
                this.logger.error('Error parsing WebSocket message:', error);
                return;
            }

            if (isSessionReconnect && message?.metadata?.message_type === 'session_welcome' && this.ws !== ws) {
                // The new session is live: switch over and drop the old socket.
                this.ws = ws;
                if (previous) {
                    previous.removeAllListeners('close');
                    previous.close();
                }
                this.sessionId = message.payload.session.id;
                this.isConnected = true;
                this.reconnectAttempts = 0;
                this.logger.info('Session migrated:', this.sessionId);
                return;
            }

            if (this.ws !== ws) return;
            this.handleMessage(message).catch(error => {
                this.logger.error('Error handling EventSub message:', error);
            });
        });

        ws.on('close', (code) => {
            if (this.ws !== ws) return;
            this.logger.info(`Disconnected from EventSub WebSocket server (code ${code})`);
            this.isConnected = false;
            this.sessionId = null;
            this.subscriptions.clear();
            if (!this.closedByUser) {
                this.attemptReconnect();
            }
        });

        ws.on('error', (error) => {
            this.logger.error('WebSocket error:', error);
        });
    }

    async handleMessage(message) {
        const metadata = message?.metadata;
        if (!metadata) return;

        // Twitch may deliver the same message more than once.
        if (metadata.message_id) {
            if (this.seenMessageIds.has(metadata.message_id)) return;
            this.seenMessageIds.add(metadata.message_id);
            if (this.seenMessageIds.size > MAX_SEEN_MESSAGES) {
                this.seenMessageIds.delete(this.seenMessageIds.values().next().value);
            }
        }

        switch (metadata.message_type) {
            case 'session_welcome':
                this.sessionId = message.payload.session.id;
                this.isConnected = true;
                this.reconnectAttempts = 0;
                this.logger.info('Session established:', this.sessionId);
                await this.createSubscriptions();
                break;

            case 'session_keepalive':
                break;

            case 'notification':
                this.handleNotification(message.payload);
                break;

            case 'session_reconnect':
                if (message.payload?.session?.reconnect_url) {
                    this.openSocket(message.payload.session.reconnect_url, true);
                }
                break;

            case 'revocation':
                this.logger.warn('Subscription revoked:', message.payload?.subscription?.type, message.payload?.subscription?.status);
                this.subscriptions.delete(message.payload?.subscription?.id);
                break;
        }
    }

    async createSubscriptions() {
        if (!this.sessionId) {
            this.logger.error('No session ID available for creating subscriptions');
            return;
        }

        const condition = { broadcaster_user_id: this.broadcasterId };
        const subscriptionTypes = [
            { type: 'channel.subscribe', version: '1', condition },
            { type: 'channel.subscription.message', version: '1', condition },
            { type: 'channel.subscription.gift', version: '1', condition },
            { type: 'channel.cheer', version: '1', condition }
        ];

        for (const subscription of subscriptionTypes) {
            try {
                const response = await fetch('https://api.twitch.tv/helix/eventsub/subscriptions', {
                    method: 'POST',
                    headers: {
                        'Client-ID': TWITCH_CLIENT_ID,
                        'Authorization': `Bearer ${this.accessToken}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        ...subscription,
                        transport: {
                            method: 'websocket',
                            session_id: this.sessionId
                        }
                    })
                });

                const data = await response.json().catch(() => ({}));
                if (!response.ok) {
                    this.logger.error(`Failed to create subscription for ${subscription.type}:`, data);
                    continue;
                }

                this.subscriptions.add(data.data[0].id);
                this.logger.info(`Successfully subscribed to ${subscription.type}`);
            } catch (error) {
                this.logger.error(`Error creating subscription for ${subscription.type}:`, error);
            }
        }
    }

    handleNotification(payload) {
        const event = payload?.event;
        if (!event) return;

        switch (payload.subscription?.type) {
            case 'channel.subscribe':
                this.handleSubscription(event);
                break;

            case 'channel.subscription.message':
                this.handleResubscription(event);
                break;

            case 'channel.subscription.gift':
                this.handleSubscriptionGift(event);
                break;

            case 'channel.cheer':
                this.handleCheer(event);
                break;
        }
    }

    minutesForTier(tier) {
        const setting = TIER_SETTING[tier];
        return setting ? this.timerSettings[setting] : 0;
    }

    emitIncrement(timeToAdd, reason) {
        if (!(timeToAdd > 0)) return;
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            this.mainWindow.webContents.send('timer-increment', { timeToAdd, reason });
        }
    }

    handleSubscription(event) {
        // Gifted subs also fire channel.subscribe once per recipient; they are
        // counted through channel.subscription.gift instead so they are not
        // added twice.
        if (event.is_gift) return;

        const timeToAdd = this.minutesForTier(event.tier) * 60;
        this.emitIncrement(timeToAdd, `Subscription: ${displayName(event)} (Tier ${event.tier / 1000})`);
    }

    handleResubscription(event) {
        const timeToAdd = this.minutesForTier(event.tier) * 60;
        const months = event.cumulative_months || 1;
        this.emitIncrement(
            timeToAdd,
            `Resub: ${displayName(event)} (Tier ${event.tier / 1000}) - ${months} month${months > 1 ? 's' : ''}`
        );
    }

    handleSubscriptionGift(event) {
        const totalGifts = Number(event.total) || 0;
        const timeToAdd = this.minutesForTier(event.tier) * totalGifts * 60;
        this.emitIncrement(timeToAdd, `Gift Subs: ${displayName(event)} (${totalGifts}x Tier ${event.tier / 1000})`);
    }

    handleCheer(event) {
        const bits = Number(event.bits) || 0;
        const timeToAdd = this.timerSettings.bitsTimeIncrement * bits * 60;
        this.emitIncrement(timeToAdd, `Bits: ${displayName(event)} (${bits} bits)`);
    }

    attemptReconnect() {
        if (this.closedByUser) return;
        if (this.reconnectAttempts >= this.maxReconnectAttempts) {
            this.logger.error('Max reconnection attempts reached');
            if (this.mainWindow && !this.mainWindow.isDestroyed()) {
                this.mainWindow.webContents.send('twitch-auth-error', {
                    message: 'Lost connection to Twitch events. Please reconnect your Twitch account.'
                });
            }
            return;
        }

        this.reconnectAttempts++;
        const delay = this.reconnectDelay * Math.pow(2, this.reconnectAttempts - 1);
        this.logger.info(`Attempting to reconnect in ${delay}ms (attempt ${this.reconnectAttempts})`);

        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => {
            if (!this.closedByUser) {
                this.openSocket(EVENTSUB_URL, false);
            }
        }, delay);
    }

    updateSettings(settings = {}) {
        const next = { ...this.timerSettings };
        for (const key of Object.keys(DEFAULT_TIMER_SETTINGS)) {
            const value = Number.parseFloat(settings[key]);
            if (Number.isFinite(value) && value >= 0) {
                next[key] = value;
            }
        }
        this.timerSettings = next;
    }

    async disconnect() {
        this.closedByUser = true;
        clearTimeout(this.reconnectTimer);
        if (this.ws) {
            await this.removeSubscriptions();
            this.ws.close();
            this.ws = null;
        }
        this.isConnected = false;
    }

    updateToken(token, id) {
        this.accessToken = token;
        this.broadcasterId = id;
    }

    async removeSubscriptions() {
        // WebSocket subscriptions are also dropped by Twitch when the socket
        // closes, so failures here are logged and never block shutdown.
        for (const subscriptionId of [...this.subscriptions]) {
            try {
                const response = await fetch(`https://api.twitch.tv/helix/eventsub/subscriptions?id=${encodeURIComponent(subscriptionId)}`, {
                    method: 'DELETE',
                    headers: {
                        'Client-ID': TWITCH_CLIENT_ID,
                        'Authorization': `Bearer ${this.accessToken}`
                    },
                    signal: AbortSignal.timeout(5000)
                });
                if (response.status === 204) {
                    this.logger.info(`Removed subscription ${subscriptionId}`);
                } else {
                    this.logger.warn(`Failed to remove subscription ${subscriptionId} (status ${response.status})`);
                }
            } catch (error) {
                this.logger.warn(`Failed to remove subscription ${subscriptionId}:`, error);
            }
            this.subscriptions.delete(subscriptionId);
        }
    }
}

module.exports = EventSubClient;
