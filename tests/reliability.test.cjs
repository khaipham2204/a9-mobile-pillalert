const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const base64 = { encode: (s) => Buffer.from(s, 'binary').toString('base64'), decode: (s) => Buffer.from(s, 'base64').toString('binary') };

function load(file, mocks = {}, globals = {}) {
  const module = { exports: {} };
  const output = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  vm.runInNewContext(output.outputText, { module, exports: module.exports,
    require: (id) => Object.hasOwn(mocks, id) ? mocks[id] : require(id),
    setTimeout, clearTimeout, console, Buffer, Uint8Array, DataView, ...globals }, { filename: file });
  return module.exports;
}

function createStore(init) {
  let state;
  const get = () => state;
  const set = (patch) => { state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }; };
  const store = (selector = (s) => s) => selector(state);
  Object.assign(store, { getState: get, setState: set });
  state = init(set, get);
  return store;
}

function notificationFixture(granted = true, channelEnabled = true, { native = true, alreadyGranted = false, legacyChannel = false } = {}) {
  const events = [], jobs = new Map([['unrelated', { identifier: 'unrelated', content: { data: {} } }]]);
  const channels = new Set(legacyChannel ? ['dose-reminders'] : []);
  let permission = alreadyGranted ? 'granted' : 'undetermined';
  const alarms = { sets: [], current: [] };
  const types = load('components/home/types.ts');
  const notifications = {
    AndroidImportance: { MAX: 5, NONE: 0 }, AndroidNotificationVisibility: { PUBLIC: 1 },
    AndroidAudioUsage: { ALARM: 4 }, AndroidAudioContentType: { SONIFICATION: 4 },
    AndroidNotificationPriority: { MAX: 2 }, SchedulableTriggerInputTypes: { DAILY: 'daily' },
    deleteNotificationChannelAsync: async (id) => { events.push(`delete:${id}`); channels.delete(id); },
    setNotificationChannelAsync: async (id) => { events.push('channel'); channels.add(id); },
    getNotificationChannelAsync: async (id) => channels.has(id) ? { importance: channelEnabled ? 5 : 0 } : null,
    getPermissionsAsync: async () => { events.push('permission-check'); return { status: permission, canAskAgain: true }; },
    requestPermissionsAsync: async () => { events.push('permission'); permission = granted ? 'granted' : 'denied'; return { status: permission }; },
    getAllScheduledNotificationsAsync: async () => [...jobs.values()],
    scheduleNotificationAsync: async (job) => { await Promise.resolve(); jobs.set(job.identifier, job); return job.identifier; },
    cancelScheduledNotificationAsync: async (id) => { jobs.delete(id); },
    cancelAllScheduledNotificationsAsync: async () => { throw new Error('Must not cancel unrelated alarms'); },
  };
  const alarmModule = {
    isAvailable: native,
    setDailyReminders: async (channelId, reminders) => {
      await Promise.resolve();
      alarms.sets.push({ channelId, reminders }); alarms.current = reminders;
    },
    getDailyReminders: async () => alarms.current,
  };
  const helpers = load('components/home/helpers.ts', {
    '@/modules/pillalert-alarms': alarmModule,
    '@/store/storage': { storage: {} }, './types': types,
    'date-fns': { format() {}, set() {} }, 'expo-battery': {},
    'expo-constants': {}, 'expo-intent-launcher': {}, 'expo-speech': {},
    'expo-notifications': notifications, 'react-native': { Platform: { OS: 'android',Version:33 } },
  });
  return { helpers, events, jobs, alarms };
}
const minuteOf = (alarms, slot) => alarms.current.find((r) => r.id === `pillalert-dose-${slot}`).minute;

test('notification channel exists before Android permission request', async () => {
  const { helpers, events } = notificationFixture();
  assert.equal(await helpers.syncSlotNotifications(['08:30','12:30','18:30']), true);
  assert.deepEqual(events.slice(0, 3), ['channel','permission-check','permission']);
});
test('an already granted permission never opens the system prompt again', async () => {
  const { helpers, events } = notificationFixture(true, true, { alreadyGranted: true });
  for (let i = 0; i < 5; i++) await helpers.syncSlotNotifications([`08:3${i}`,'12:30','18:30']);
  assert.equal(events.includes('permission'), false);
});
test('the legacy channel is deleted once, not on every sync', async () => {
  const { helpers, events } = notificationFixture(true, true, { legacyChannel: true });
  for (let i = 0; i < 3; i++) await helpers.syncSlotNotifications(['08:30','12:30','18:30']);
  assert.equal(events.filter((e) => e === 'delete:dose-reminders').length, 1);
});
test('Android reminders are armed as native alarm-clock alarms, not expo jobs', async () => {
  const { helpers, jobs, alarms } = notificationFixture();
  jobs.set('pillalert-dose-noon', { identifier: 'pillalert-dose-noon', content: { data: { slotKey: 'noon' } } });
  assert.equal(await helpers.syncSlotNotifications(['08:30','12:05','18:30']), true);
  assert.deepEqual(JSON.parse(JSON.stringify(alarms.current.map((r) => [r.id, r.hour, r.minute, r.slotIndex]))),
    [['pillalert-dose-morning',8,30,0],['pillalert-dose-noon',12,5,1],['pillalert-dose-evening',18,30,2]]);
  assert.equal(alarms.sets[0].channelId, 'dose-alarm-v2');
  assert.deepEqual([...jobs.keys()], ['unrelated']);
  assert.equal(await helpers.countScheduledReminders(), 3);
});
test('four overlapping schedule changes leave exactly the latest three reminders', async () => {
  const { helpers, jobs, alarms } = notificationFixture();
  for (let i=0;i<3;i++) jobs.set(`legacy-${i}`, { identifier:`legacy-${i}`,content:{data:{slotKey:['morning','noon','evening'][i]}} });
  const results = await Promise.all([0,1,2,3].map((i) => helpers.syncSlotNotifications([`08:3${i}`,'12:30','18:30'])));
  assert.equal(results.every(Boolean), true);
  assert.equal(alarms.current.length, 3);
  assert.equal(minuteOf(alarms, 'morning'), 33);
  assert.equal(jobs.has('unrelated'), true);
  assert.equal([...jobs.keys()].some((k) => k.startsWith('legacy')), false);
});
test('dose times without tablets get no phone reminder', async () => {
  const { helpers, alarms } = notificationFixture();
  await helpers.syncSlotNotifications(['08:30','12:30','18:30']);
  assert.equal(await helpers.syncSlotNotifications(['08:30','12:30','18:30'], [true,false,true]), true);
  assert.deepEqual([...alarms.current.map((r) => r.id)], ['pillalert-dose-morning','pillalert-dose-evening']);
  assert.deepEqual([...helpers.activeSlots([{ morning: 0, noon: 2, evening: 0 }])], [false,true,false]);
  const fallback = notificationFixture(true, true, { native: false });
  await fallback.helpers.syncSlotNotifications(['08:30','12:30','18:30']);
  await fallback.helpers.syncSlotNotifications(['08:30','12:30','18:30'], [false,true,true]);
  assert.equal(fallback.jobs.has('pillalert-dose-morning'), false);
  assert.equal(fallback.jobs.has('pillalert-dose-noon'), true);
});
test('without the native module reminders fall back to expo daily jobs', async () => {
  const { helpers, jobs, alarms } = notificationFixture(true, true, { native: false });
  assert.equal(await helpers.syncSlotNotifications(['08:33','12:30','18:30']), true);
  assert.equal(alarms.sets.length, 0);
  assert.equal(jobs.get('pillalert-dose-morning').trigger.minute, 33);
  assert.equal(await helpers.countScheduledReminders(), 3);
});
test('permission denial preserves existing jobs and never claims reminders ready', async () => {
  const { helpers, jobs, alarms } = notificationFixture(false);
  assert.equal(await helpers.syncSlotNotifications(['08:30','12:30','18:30']), false);
  assert.equal(jobs.size, 1);
  assert.equal(alarms.sets.length, 0);
});
test('a disabled Android channel is not reported as ready', async () => {
  const {helpers,jobs,alarms}=notificationFixture(true,false);
  assert.equal(await helpers.syncSlotNotifications(['08:30','12:30','18:30']),false);
  assert.equal(jobs.size,1);
  assert.equal(alarms.sets.length, 0);
});
test('invalid times cannot replace a valid schedule', async () => {
  const { helpers, alarms } = notificationFixture();
  await helpers.syncSlotNotifications(['08:30','12:30','18:30']);
  assert.equal(await helpers.syncSlotNotifications(['24:00','12:30','18:30']), false);
  assert.equal(alarms.current.find((r) => r.id === 'pillalert-dose-morning').hour, 8);
  for (const value of ['99:99','-1:00','08:60','bad']) assert.equal(helpers.timeToMinutes(value), null);
});

function otaFixture(mode) {
  let notify, reads = 0, removed = false;
  const queries=[];
  const info = { version: 'synthetic', state: 'ok', crcs: {} };
  const full = Buffer.concat([Buffer.from([7,0]),Buffer.from(JSON.stringify(info))]).toString('base64');
  const manager = {
    monitorCharacteristicForDevice: (_a,_b,_c,callback) => { notify=callback; return { remove() { removed=true; } }; },
    writeCharacteristicWithResponseForDevice: async (_device,_service,_characteristic,data) => {
      if (mode==='write-error') throw new Error('GATT write failed');
      if (mode==='per-file' || mode==='changed-version' || mode==='bad-crc') {
        const request=Buffer.from(data,'base64');
        const names=JSON.parse(request.subarray(1).toString());queries.push(names);
        assert.ok(names.length<=1,'INFO request must fit a single-file reply');
        const result={version:mode==='changed-version' && queries.length>1 ? 'changed' : 'synthetic',state:'ok',crcs:Object.fromEntries(names.map((n)=>[n,mode==='bad-crc' ? -1 : 1234]))};
        notify(null,{value:Buffer.concat([Buffer.from([7,0]),Buffer.from(JSON.stringify(result))]).toString('base64')});
        return;
      }
      const value = mode==='truncated' ? Buffer.from([7,0,123]).toString('base64') : full;
      notify(null,{value});
    },
    readCharacteristicForDevice: async () => { reads++; if (mode==='valid-no-read') throw new Error('ATT long read unsupported'); return {value:full}; },
  };
  const { OtaChannel } = load('store/firmwareStore.ts', {
    '@/constants/firmwareBundle': { FIRMWARE_BUNDLE:{version:'synthetic',files:[]} },
    '@/store/bluetoothStore': { manager, BLE_SERVICE_UUID:'service',BLE_OTA_CHAR_UUID:'ota',useBluetoothStore:{getState:()=>({})} },
    'base-64':base64,'react-native':{Platform:{OS:'android'}},'react-native-ble-plx':{},'zustand':{create:createStore},
  });
  return {channel:new OtaChannel('synthetic-device'),queries,reads:()=>reads,removed:()=>removed};
}
test('valid OTA INFO notify succeeds even when ATT read would fail', async () => {
  const f=otaFixture('valid-no-read'); f.channel.open();
  const info=await f.channel.info([]); f.channel.close();
  assert.equal(info.version,'synthetic'); assert.equal(f.reads(),0); assert.equal(f.removed(),true);
});
test('truncated OTA INFO uses validated read fallback', async () => {
  const f=otaFixture('truncated'); f.channel.open();
  assert.equal((await f.channel.info([])).state,'ok'); f.channel.close(); assert.equal(f.reads(),1);
});
test('failed OTA write rejects and clears pending timer', async () => {
  const f=otaFixture('write-error'); f.channel.open();
  await assert.rejects(f.channel.send(new Uint8Array([1])),/GATT write failed/); f.channel.close();
});
test('OTA CRC checks use one file per reply and merge the complete result', async () => {
  const f=otaFixture('per-file');f.channel.open();
  const result=await f.channel.info(['app.py','ble_server.py','ds3231.py','sh1106.py']);f.channel.close();
  assert.equal(f.queries.length,4);assert.equal(Object.keys(result.crcs).length,4);assert.equal(f.reads(),0);
});
test('a firmware version change during CRC checks fails closed', async () => {
  const f=otaFixture('changed-version');f.channel.open();
  await assert.rejects(f.channel.info(['app.py','ble_server.py']),/changed during/);f.channel.close();
});
test('invalid board CRC cannot be used to accept an update check', async () => {
  const f=otaFixture('bad-crc');f.channel.open();
  await assert.rejects(f.channel.info(['app.py']),/Invalid firmware CRC/);f.channel.close();
});

function bluetoothFixture() {
  const timers=new Map(), disconnects=[], devices=new Map(); let next=0, connectCalls=0;
  const service='12345678-1234-1234-1234-1234567890ab';
  const char='abcdefab-1234-5678-1234-abcdefabcdef';
  const appState={currentState:'active',addEventListener:()=>({remove(){}})};
  const manager={
    onStateChange:(callback)=>{callback('on');return {remove(){}};},
    isDeviceConnected:async(id)=>devices.get(id)?.online===true,
    connectToDevice:async(id)=>{connectCalls++;const device=devices.get(id);device.online=true;return device;},
    requestMTUForDevice:async()=>({mtu:247}),stopDeviceScan(){},
    cancelDeviceConnection:async(id)=>{if(devices.get(id))devices.get(id).online=false;},
    writeCharacteristicWithResponseForDevice:async()=>{},
    onDeviceDisconnected:(id,callback)=>{const sub={id,callback,active:true};disconnects.push(sub);return {remove(){sub.active=false;}};},
  };
  const module=load('store/bluetoothStore.ts', {
    '@/constants/theme':{BLE_DATA_TYPE:{EVENT:'event'},BLE_EVENT_TYPE:{SETTING_TIME:'time'}},
    '@/utils/NavigationService':{navigate(){}},'base-64':base64,
    'react-native':{AppState:appState,Platform:{OS:'android',Version:33},PermissionsAndroid:{}},
    'react-native-ble-plx':{BleManager:function(){return manager;},State:{PoweredOn:'on'}},'zustand':{create:createStore},
  },{setTimeout:(fn)=>{const id=++next;timers.set(id,fn);return id;},clearTimeout:(id)=>timers.delete(id)});
  const store=module.useBluetoothStore;store.getState().init();
  const device=(id)=>{const d={id,name:'PillAlert',online:false,discoverAllServicesAndCharacteristics:async()=>d,services:async()=>[{uuid:service}],characteristicsForService:async()=>[{uuid:char,isWritableWithResponse:true,isNotifiable:true}],monitorCharacteristicForService:()=>({remove(){}})};devices.set(id,d);return d;};
  return {store,device,timers,disconnects,manager,calls:()=>connectCalls,
    drop(id){devices.get(id).online=false;disconnects.filter((s)=>s.id===id&&s.active).forEach((s)=>s.callback());},
    async runTimer(){const [id,fn]=timers.entries().next().value;timers.delete(id);await fn();}};
}
test('unexpected BLE drop reconnects while foregrounded', async () => {
  const f=bluetoothFixture();await f.store.getState().connectToDevice(f.device('a'));
  f.drop('a');assert.equal(f.timers.size,1);await f.runTimer();
  assert.equal(f.calls(),2);assert.equal(f.store.getState().connectedDevice.id,'a');
});
test('manual BLE disconnect does not reconnect or accept stale disconnect callbacks', async () => {
  const f=bluetoothFixture();await f.store.getState().connectToDevice(f.device('a'));
  const old=f.disconnects[0];await f.store.getState().disconnectDevice();old.callback();
  assert.equal(f.timers.size,0);assert.equal(f.store.getState().connectedDevice,null);
});
test('checking an already connected BLE device keeps its disconnect listener valid', async () => {
  const f=bluetoothFixture();const device=f.device('a');await f.store.getState().connectToDevice(device);
  await f.store.getState().connectToDevice(device);f.drop('a');assert.equal(f.timers.size,1);
});
test('late old-device disconnect cannot clear the newly selected device', async () => {
  const f=bluetoothFixture();await f.store.getState().connectToDevice(f.device('a'));
  const old=f.disconnects[0];await f.store.getState().connectToDevice(f.device('b'));old.callback();
  assert.equal(f.store.getState().connectedDevice.id,'b');
});
test('OTA expected reboot suppresses automatic reconnect until OTA releases ownership', async () => {
  const f=bluetoothFixture();await f.store.getState().connectToDevice(f.device('a'));
  f.store.getState().expectDisconnect(true);f.drop('a');assert.equal(f.timers.size,0);
  f.store.getState().expectDisconnect(false);assert.equal(f.timers.size,1);
});
test('automatic BLE reconnect stops after five failed attempts', async () => {
  const f=bluetoothFixture();await f.store.getState().connectToDevice(f.device('a'));
  f.manager.connectToDevice=async()=>{throw new Error('out of range');};
  f.drop('a');
  let attempts=0;
  while(f.timers.size){await f.runTimer();attempts++;assert.ok(attempts<=5);}
  assert.equal(attempts,5);assert.equal(f.store.getState().connectedDevice,null);
});
