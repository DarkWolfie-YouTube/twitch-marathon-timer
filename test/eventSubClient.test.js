const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Stand in for Electron's app module so the client can load outside Electron.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'eventsub-test-'));
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
    id: electronPath,
    filename: electronPath,
    loaded: true,
    exports: { app: { getPath: () => userData } }
};

const EventSubClient = require('../eventSubClient');

const logger = { info() {}, warn() {}, error() {} };

function createClient() {
    const sent = [];
    const client = new EventSubClient(logger);
    client.mainWindow = {
        isDestroyed: () => false,
        webContents: { send: (channel, data) => sent.push({ channel, data }) }
    };
    return { client, sent };
}

function notification(id, type, event) {
    return {
        metadata: { message_id: id, message_type: 'notification' },
        payload: { subscription: { type }, event }
    };
}

test('counts gifted subs once, through the gift event', async () => {
    const { client, sent } = createClient();
    await client.handleMessage(notification('1', 'channel.subscription.gift', {
        user_name: 'Gifter', tier: '1000', total: 5
    }));
    await client.handleMessage(notification('2', 'channel.subscribe', {
        user_name: 'Recipient', tier: '1000', is_gift: true
    }));

    assert.equal(sent.length, 1);
    assert.equal(sent[0].data.timeToAdd, 5 * 5 * 60);
});

test('adds time for resubs', async () => {
    const { client, sent } = createClient();
    await client.handleMessage(notification('3', 'channel.subscription.message', {
        user_name: 'Viewer', tier: '2000', cumulative_months: 4
    }));

    assert.equal(sent[0].data.timeToAdd, 10 * 60);
    assert.match(sent[0].data.reason, /Resub: Viewer \(Tier 2\) - 4 months/);
});

test('ignores duplicate deliveries of the same message', async () => {
    const { client, sent } = createClient();
    const message = notification('4', 'channel.cheer', { user_name: 'Cheerer', bits: 100 });
    await client.handleMessage(message);
    await client.handleMessage(message);

    assert.equal(sent.length, 1);
    assert.equal(sent[0].data.timeToAdd, 60);
});

test('uses updated settings without reconnecting', async () => {
    const { client, sent } = createClient();
    client.updateSettings({ tier1SubTime: '7', bitsTimeIncrement: 'not a number' });
    await client.handleMessage(notification('5', 'channel.subscribe', { user_name: 'New', tier: '1000' }));

    assert.equal(sent[0].data.timeToAdd, 7 * 60);
    assert.equal(client.timerSettings.bitsTimeIncrement, 0.01);
});

test('labels anonymous gifts', async () => {
    const { client, sent } = createClient();
    await client.handleMessage(notification('6', 'channel.subscription.gift', {
        user_name: null, is_anonymous: true, tier: '1000', total: 1
    }));

    assert.match(sent[0].data.reason, /Anonymous/);
});
