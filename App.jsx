import React, { useState, useEffect, useCallback } from 'react';
import {
  Play, Square, Plus, Layers, FolderOpen, Settings,
  Video, Terminal, LayoutGrid, List, Pause, Trash2,
  RefreshCw, CheckCircle2, X, FileText, Loader2, Cpu, Cloud, AlertCircle,
  Power, Zap
} from 'lucide-react';

function detectPlatform(url) {
  if (!url) return '未知平台';
  if (url.includes('douyin.com')) return '抖音';
  if (url.includes('bilibili.com')) return 'B站';
  if (url.includes('kuaishou.com')) return '快手';
  if (url.includes('xiaohongshu.com') || url.includes('xhslink.com')) return '小红书';
  if (url.includes('douyu.com')) return '斗鱼';
  if (url.includes('huya.com')) return '虎牙';
  return '其他平台';
}

const API_PRESETS = [
  {
    name: '硅基流动（国内直连）',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'FunAudioLLM/SenseVoiceSmall',
  },
  {
    name: 'Groq（海外极速）',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'whisper-large-v3-turbo',
  },
  {
    name: 'OpenAI 官方',
    baseUrl: 'https://api.openai.com/v1',
    model: 'whisper-1',
  },
];

function ToggleSwitch({ checked, onChange }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors duration-200 ${
        checked ? 'bg-[#0067c0]' : 'bg-gray-300'
      }`}
    >
      <span
        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition duration-200 mt-0.5 ${
          checked ? 'translate-x-5.5' : 'translate-x-0.5'
        }`}
      />
    </button>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState('rooms');
  const [viewMode, setViewMode] = useState('card');
  const [apiReady, setApiReady] = useState(false);

  const [rooms, setRooms] = useState([]);
  const [videos, setVideos] = useState([]);
  const [logs, setLogs] = useState([]);
  const [isRunning, setIsRunning] = useState(false);
  const [subBusy, setSubBusy] = useState(false);
  const [subCurrent, setSubCurrent] = useState('');
  const [subQueueCount, setSubQueueCount] = useState(0);
  const [toast, setToast] = useState('');

  // 弹窗状态
  const [showAddModal, setShowAddModal] = useState(false);
  const [singleUrl, setSingleUrl] = useState('');
  const [singleQuality, setSingleQuality] = useState('原画');

  const [showBatchModal, setShowBatchModal] = useState(false);
  const [batchText, setBatchText] = useState('');

  // 启动与自动值守设置
  const [appSettings, setAppSettings] = useState({
    auto_launch_on_boot: false,
    auto_start_recording: false,
  });

  // 录制设置
  const [videoFormat, setVideoFormat] = useState('ts');
  const [autoMp4, setAutoMp4] = useState('是');
  const [loopTime, setLoopTime] = useState('300');

  // 字幕导出设置
  const [subConfig, setSubConfig] = useState({
    enabled: true,
    engine: 'local',
    local_model: 'large-v3-turbo',
    local_device: 'auto',
    hf_mirror: 'https://hf-mirror.com',
    api_base_url: 'https://api.siliconflow.cn/v1',
    api_key: '',
    api_model: 'FunAudioLLM/SenseVoiceSmall',
  });

  const showToast = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3000);
  };

  const getApi = () => window.pywebview?.api;

  const refreshVideos = useCallback(async () => {
    const api = getApi();
    if (!api) return;
    const videoList = await api.list_videos();
    setVideos(videoList || []);
  }, []);

  const loadAllData = useCallback(async () => {
    const api = getApi();
    if (!api) return;
    try {
      const [roomList, videoList, status, cfg, sCfg, aCfg] = await Promise.all([
        api.get_rooms(),
        api.list_videos(),
        api.get_status(),
        api.get_config(),
        api.get_subtitle_config(),
        api.get_app_settings ? api.get_app_settings() : Promise.resolve(null),
      ]);
      setRooms(roomList || []);
      setVideos(videoList || []);
      setIsRunning(Boolean(status?.is_running));
      setLogs(status?.logs || []);
      setSubBusy(Boolean(status?.subtitle_busy));
      setSubCurrent(status?.subtitle_current || '');
      setSubQueueCount(status?.subtitle_queue_count || 0);

      const rec = cfg?.['录制设置'] || {};
      if (rec['视频保存格式ts|mkv|flv|mp4|mp3音频|m4a音频']) {
        setVideoFormat(rec['视频保存格式ts|mkv|flv|mp4|mp3音频|m4a音频']);
      }
      if (rec['录制完成后自动转为mp4格式']) {
        setAutoMp4(rec['录制完成后自动转为mp4格式']);
      }
      if (rec['循环时间(秒)']) {
        setLoopTime(rec['循环时间(秒)']);
      }
      if (sCfg) {
        setSubConfig((prev) => ({ ...prev, ...sCfg }));
      }
      if (aCfg) {
        setAppSettings((prev) => ({ ...prev, ...aCfg }));
      }
    } catch (err) {
      showToast('读取本地数据失败，请检查日志');
    }
  }, []);

  useEffect(() => {
    if (window.pywebview?.api) {
      setApiReady(true);
      loadAllData();
    } else {
      const onReady = () => {
        setApiReady(true);
        loadAllData();
      };
      window.addEventListener('pywebviewready', onReady);
      return () => window.removeEventListener('pywebviewready', onReady);
    }
  }, [loadAllData]);

  useEffect(() => {
    if (!apiReady) return;
    const timer = setInterval(async () => {
      const api = getApi();
      if (!api) return;
      const status = await api.get_status();
      setIsRunning(Boolean(status?.is_running));
      setLogs(status?.logs || []);
      setSubBusy(Boolean(status?.subtitle_busy));
      setSubCurrent(status?.subtitle_current || '');
      setSubQueueCount(status?.subtitle_queue_count || 0);
      if (activeTab === 'videos') {
        const videoList = await api.list_videos();
        setVideos(videoList || []);
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [apiReady, activeTab]);

  const syncRooms = async (nextRooms, tip) => {
    setRooms(nextRooms);
    const api = getApi();
    if (api) await api.save_rooms(nextRooms);
    if (tip) showToast(tip);
  };

  const handleAddSingle = async () => {
    const url = singleUrl.trim();
    if (!url.startsWith('http')) {
      showToast('请输入以 http 开头的有效直播间链接');
      return;
    }
    if (rooms.some((r) => r.url === url)) {
      showToast('该直播间已在列表中');
      return;
    }
    const next = [...rooms, { id: Date.now(), url, quality: singleQuality, paused: false }];
    await syncRooms(next, '已添加直播间并写入配置');
    setSingleUrl('');
    setShowAddModal(false);
  };

  const handleBatchAdd = async () => {
    const lines = batchText.split('\n').map((l) => l.trim()).filter(Boolean);
    const existing = new Set(rooms.map((r) => r.url));
    const added = [];

    lines.forEach((line, idx) => {
      const paused = line.startsWith('#');
      const clean = line.replace(/^#+/, '').trim();
      let quality = '原画';
      let url = clean;

      const sepIndex = clean.search(/[,，]/);
      if (sepIndex > -1 && !clean.slice(0, sepIndex).startsWith('http')) {
        quality = clean.slice(0, sepIndex).trim() || '原画';
        url = clean.slice(sepIndex + 1).trim();
      }

      if (url.startsWith('http') && !existing.has(url)) {
        existing.add(url);
        added.push({ id: Date.now() + idx, url, quality, paused });
      }
    });

    if (added.length === 0) {
      showToast('没有发现可新增的有效链接');
      return;
    }
    await syncRooms([...rooms, ...added], `成功批量添加 ${added.length} 个直播间`);
    setBatchText('');
    setShowBatchModal(false);
  };

  const togglePause = (id) => {
    const next = rooms.map((r) => (r.id === id ? { ...r, paused: !r.paused } : r));
    syncRooms(next, '已更新监控状态');
  };

  const changeQuality = (id, quality) => {
    const next = rooms.map((r) => (r.id === id ? { ...r, quality } : r));
    syncRooms(next, `画质已切换为 ${quality}`);
  };

  const removeRoom = (id) => {
    const next = rooms.filter((r) => r.id !== id);
    syncRooms(next, '已移除直播间');
  };

  const handleToggleEngine = async () => {
    const api = getApi();
    if (!api) return showToast('请在桌面客户端内运行');
    if (isRunning) {
      const res = await api.stop_engine();
      setIsRunning(false);
      showToast(res.msg || '已安全停止全部录制');
    } else {
      const res = await api.start_engine();
      if (res.ok) setIsRunning(true);
      showToast(res.msg || '录制引擎已启动');
    }
  };

  const handleToggleAppSetting = async (key, nextValue) => {
    const api = getApi();
    const prev = appSettings;
    setAppSettings({ ...appSettings, [key]: nextValue });

    if (!api?.save_app_settings) {
      showToast('请在桌面客户端内生效');
      return;
    }
    try {
      const res = await api.save_app_settings({ [key]: nextValue });
      if (res?.ok) {
        if (res.settings) setAppSettings((cur) => ({ ...cur, ...res.settings }));
        showToast(res.msg || '启动设置已保存');
      } else {
        setAppSettings(prev);
        showToast(res?.msg || '设置保存失败');
      }
    } catch (err) {
      setAppSettings(prev);
      showToast('保存设置失败，请检查日志');
    }
  };

  const handleSaveRecordSettings = async () => {
    const api = getApi();
    if (!api) return;
    await api.save_config({
      录制设置: {
        '视频保存格式ts|mkv|flv|mp4|mp3音频|m4a音频': videoFormat,
        录制完成后自动转为mp4格式: autoMp4,
        '循环时间(秒)': loopTime,
      },
    });
    showToast('录制设置已保存到 config.ini');
  };

  const handleSaveSubtitleSettings = async () => {
    const api = getApi();
    if (!api) return;
    await api.save_subtitle_config(subConfig);
    showToast('字幕导出设置已保存');
  };

  const handleTranscribe = async (videoPath, force = false) => {
    const api = getApi();
    if (!api) return;
    const res = await api.transcribe_video(videoPath, force);
    showToast(res.msg || '已加入队列');
    refreshVideos();
  };

  const handleOpenTxt = async (txtPath) => {
    const api = getApi();
    if (!api) return;
    const res = await api.open_subtitle_file(txtPath);
    if (!res?.ok) showToast(res?.msg || '打开失败');
  };

  return (
    <div className="flex h-screen bg-[#f3f3f3] text-[#1f1f1f] select-none font-sans">
      {/* 左侧导航栏 */}
      <aside className="w-56 bg-[#eaeaea]/80 border-r border-black/5 flex flex-col justify-between p-3">
        <div>
          <div className="px-3 py-3 mb-2">
            <h1 className="font-semibold text-base tracking-tight text-[#0067c0]">
              DouyinLiveRecorder
            </h1>
            <p className="text-xs text-gray-500 mt-0.5">
              {apiReady ? '已连接本地录制内核' : '预览模式（未连接内核）'}
            </p>
          </div>

          <nav className="space-y-1">
            {[
              { key: 'rooms', label: '监控大厅', icon: Video },
              { key: 'videos', label: '录制文件库', icon: FolderOpen },
              { key: 'logs', label: '运行日志', icon: Terminal },
              { key: 'settings', label: '设置中心', icon: Settings },
            ].map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  onClick={() => {
                    setActiveTab(item.key);
                    if (item.key === 'videos') refreshVideos();
                    if (item.key === 'settings') loadAllData();
                  }}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm transition ${
                    active
                      ? 'bg-white text-[#0067c0] font-medium shadow-xs'
                      : 'text-gray-700 hover:bg-black/5'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {item.label}
                </button>
              );
            })}
          </nav>

          {subBusy && (
            <div className="mt-4 p-2.5 rounded-xl bg-blue-50/90 border border-blue-200/70 text-xs">
              <div className="flex items-center gap-1.5 text-[#0067c0] font-medium mb-1">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>正在导出 TXT 字幕</span>
              </div>
              <p className="text-gray-600 truncate" title={subCurrent}>{subCurrent}</p>
              {subQueueCount > 0 && (
                <p className="text-gray-400 mt-0.5">队列剩余 {subQueueCount} 个</p>
              )}
            </div>
          )}
        </div>

        {/* 底部启停控制 */}
        <div className="p-2 bg-white rounded-xl border border-black/5 shadow-xs">
          <div className="flex items-center justify-between text-xs mb-2 px-1">
            <span className="text-gray-500">引擎状态</span>
            <span className={`font-medium ${isRunning ? 'text-green-600' : 'text-gray-400'}`}>
              {isRunning ? '● 运行中' : '○ 已停止'}
            </span>
          </div>
          <button
            onClick={handleToggleEngine}
            className={`w-full flex items-center justify-center gap-2 py-2 rounded-lg text-sm font-medium text-white transition ${
              isRunning ? 'bg-red-600 hover:bg-red-700' : 'bg-[#0067c0] hover:bg-[#005a9e]'
            }`}
          >
            {isRunning ? <Square className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            {isRunning ? '安全停止全部' : '开始自动值守'}
          </button>
        </div>
      </aside>

      {/* 右侧主内容区 */}
      <main className="flex-1 flex flex-col overflow-hidden bg-white/70">
        {/* 1. 监控大厅 */}
        {activeTab === 'rooms' && (
          <div className="flex-1 flex flex-col overflow-hidden p-6">
            <div className="flex items-center justify-between mb-5">
              <div>
                <h2 className="text-xl font-semibold">监控大厅</h2>
                <p className="text-xs text-gray-500 mt-1">
                  共 {rooms.length} 个直播间，修改会自动同步至 URL_config.ini
                </p>
              </div>
              <div className="flex items-center gap-2">
                <div className="flex bg-gray-100 p-0.5 rounded-lg border border-black/5">
                  <button
                    onClick={() => setViewMode('card')}
                    className={`p-1.5 rounded-md ${viewMode === 'card' ? 'bg-white shadow-xs text-[#0067c0]' : 'text-gray-500'}`}
                  >
                    <LayoutGrid className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setViewMode('list')}
                    className={`p-1.5 rounded-md ${viewMode === 'list' ? 'bg-white shadow-xs text-[#0067c0]' : 'text-gray-500'}`}
                  >
                    <List className="w-4 h-4" />
                  </button>
                </div>
                <button
                  onClick={() => setShowBatchModal(true)}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm bg-white border border-gray-200 hover:bg-gray-50"
                >
                  <Layers className="w-4 h-4 text-[#0067c0]" /> 批量添加
                </button>
                <button
                  onClick={() => setShowAddModal(true)}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm bg-[#0067c0] text-white hover:bg-[#005a9e]"
                >
                  <Plus className="w-4 h-4" /> 添加直播间
                </button>
              </div>
            </div>

            {rooms.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center text-gray-400 border-2 border-dashed border-gray-200 rounded-2xl">
                <Video className="w-10 h-10 mb-2 opacity-40" />
                <p className="text-sm">还没有添加直播间，点击右上角开始添加</p>
              </div>
            ) : (
              <div
                className={
                  viewMode === 'card'
                    ? 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 overflow-y-auto pr-1'
                    : 'space-y-2 overflow-y-auto pr-1'
                }
              >
                {rooms.map((room) => (
                  <div
                    key={room.id}
                    className={`bg-white border border-gray-200/80 rounded-xl p-4 shadow-xs flex ${
                      viewMode === 'card'
                        ? 'flex-col justify-between gap-3'
                        : 'items-center justify-between gap-4'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-xs px-2 py-0.5 rounded-full bg-blue-50 text-[#0067c0] font-medium">
                          {detectPlatform(room.url)}
                        </span>
                        <span
                          className={`text-xs px-2 py-0.5 rounded-full ${
                            room.paused
                              ? 'bg-gray-100 text-gray-500'
                              : isRunning
                              ? 'bg-green-50 text-green-700'
                              : 'bg-amber-50 text-amber-700'
                          }`}
                        >
                          {room.paused ? '已暂停' : isRunning ? '值守中' : '待启动'}
                        </span>
                      </div>
                      <p className="text-sm text-gray-800 truncate" title={room.url}>
                        {room.url}
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-2 shrink-0">
                      <select
                        value={room.quality}
                        onChange={(e) => changeQuality(room.id, e.target.value)}
                        className="text-xs border border-gray-200 rounded-md px-2 py-1 bg-gray-50"
                      >
                        <option value="原画">原画</option>
                        <option value="蓝光">蓝光</option>
                        <option value="超清">超清</option>
                        <option value="高清">高清</option>
                        <option value="标清">标清</option>
                      </select>

                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => togglePause(room.id)}
                          title={room.paused ? '恢复监控' : '暂停监控'}
                          className="p-1.5 rounded-md hover:bg-gray-100 text-gray-600"
                        >
                          {room.paused ? <Play className="w-4 h-4 text-green-600" /> : <Pause className="w-4 h-4" />}
                        </button>
                        <button
                          onClick={() => removeRoom(room.id)}
                          title="删除"
                          className="p-1.5 rounded-md hover:bg-red-50 text-red-500"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 2. 录制文件库 */}
        {activeTab === 'videos' && (
          <div className="flex-1 flex flex-col overflow-hidden p-6">
            <div className="flex items-center justify-between mb-5">
              <div>
                <h2 className="text-xl font-semibold">录制文件库</h2>
                <p className="text-xs text-gray-500 mt-1">
                  自动导出功能当前已{subConfig.enabled ? '开启' : '关闭'}，也可以随时对历史录像手动生成 TXT 字幕
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={refreshVideos}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm bg-white border border-gray-200 hover:bg-gray-50"
                >
                  <RefreshCw className="w-4 h-4" /> 刷新
                </button>
                <button
                  onClick={() => getApi()?.open_downloads_folder()}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm bg-[#0067c0] text-white hover:bg-[#005a9e]"
                >
                  <FolderOpen className="w-4 h-4" /> 打开本地文件夹
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto space-y-2 pr-1">
              {videos.length === 0 ? (
                <p className="text-sm text-gray-400 text-center mt-20">downloads 文件夹暂无已录制视频</p>
              ) : (
                videos.map((v, i) => (
                  <div
                    key={i}
                    className="bg-white border border-gray-200 rounded-xl p-3.5 flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate" title={v.name}>{v.name}</p>
                      <p className="text-xs text-gray-400 mt-0.5">{v.mtime} · {v.size_mb} MB</p>
                      {v.subtitle_status === 'error' && v.subtitle_error && (
                        <p className="text-xs text-red-500 mt-1 flex items-center gap-1">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{v.subtitle_error}</span>
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {v.subtitle_status === 'done' && (
                        <>
                          <button
                            onClick={() => handleOpenTxt(v.txt_path)}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-green-50 text-green-700 border border-green-200 hover:bg-green-100"
                          >
                            <FileText className="w-3.5 h-3.5" /> 打开 TXT 字幕
                          </button>
                          <button
                            onClick={() => handleTranscribe(v.path, true)}
                            title="重新生成字幕"
                            className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}

                      {v.subtitle_status === 'processing' && (
                        <span className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-50 text-[#0067c0]">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" /> 正在生成字幕...
                        </span>
                      )}

                      {v.subtitle_status === 'queued' && (
                        <span className="px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-50 text-amber-700">
                          排队等待中
                        </span>
                      )}

                      {(v.subtitle_status === 'none' || v.subtitle_status === 'error') && (
                        <button
                          onClick={() => handleTranscribe(v.path, true)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-gray-200 text-gray-700 hover:border-[#0067c0] hover:text-[#0067c0]"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          {v.subtitle_status === 'error' ? '重试生成字幕' : '生成 TXT 字幕'}
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* 3. 运行日志 */}
        {activeTab === 'logs' && (
          <div className="flex-1 flex flex-col overflow-hidden p-6">
            <h2 className="text-xl font-semibold mb-4">实时运行日志</h2>
            <div className="flex-1 bg-[#1e1e1e] text-gray-200 rounded-xl p-4 font-mono text-xs overflow-y-auto space-y-1">
              {logs.length === 0 ? (
                <p className="text-gray-500">暂无日志输出，点击左下角“开始自动值守”启动内核...</p>
              ) : (
                logs.map((line, i) => <div key={i}>{line}</div>)
              )}
            </div>
          </div>
        )}

        {/* 4. 设置中心 */}
        {activeTab === 'settings' && (
          <div className="flex-1 overflow-y-auto p-6">
            <div className="max-w-2xl space-y-6 pb-8">
              <h2 className="text-xl font-semibold">设置中心</h2>

              {/* 新增卡片：启动与自动值守设置 */}
              <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-4">
                <h3 className="text-sm font-semibold text-gray-800 border-b border-gray-100 pb-2">
                  启动与无人值守设置（点击开关立即生效）
                </h3>

                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <Power className="w-4 h-4 text-[#0067c0] mt-0.5 shrink-0" />
                    <div>
                      <p className="text-sm font-medium">开机自动启动</p>
                      <p className="text-xs text-gray-500">
                        Windows 开机登录桌面后自动打开本软件（免管理员权限，随时可关）
                      </p>
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={appSettings.auto_launch_on_boot}
                    onChange={(val) => handleToggleAppSetting('auto_launch_on_boot', val)}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 pt-2 border-t border-gray-100">
                  <div className="flex items-start gap-3">
                    <Zap className="w-4 h-4 text-[#0067c0] mt-0.5 shrink-0" />
                    <div>
                      <p className="text-sm font-medium">开启软件自动开始监控录制</p>
                      <p className="text-xs text-gray-500">
                        每次打开软件后自动巡逻监控大厅里未暂停的直播间，无需手动点击启动
                      </p>
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={appSettings.auto_start_recording}
                    onChange={(val) => handleToggleAppSetting('auto_start_recording', val)}
                  />
                </div>
              </div>

              {/* 卡片二：基础录制设置 */}
              <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-4">
                <h3 className="text-sm font-semibold text-gray-800 border-b border-gray-100 pb-2">
                  录制与转码设置
                </h3>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium">默认录制格式</p>
                    <p className="text-xs text-gray-500">推荐 TS，断电或异常中断不易损坏文件</p>
                  </div>
                  <select
                    value={videoFormat}
                    onChange={(e) => setVideoFormat(e.target.value)}
                    className="border border-gray-200 rounded-lg px-3 py-1.5 text-sm"
                  >
                    <option value="ts">TS（推荐）</option>
                    <option value="mp4">MP4</option>
                    <option value="flv">FLV</option>
                    <option value="mkv">MKV</option>
                  </select>
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium">录制完成后自动转为 MP4</p>
                    <p className="text-xs text-gray-500">方便直接用手机或剪辑软件打开</p>
                  </div>
                  <select
                    value={autoMp4}
                    onChange={(e) => setAutoMp4(e.target.value)}
                    className="border border-gray-200 rounded-lg px-3 py-1.5 text-sm"
                  >
                    <option value="是">开启</option>
                    <option value="否">关闭</option>
                  </select>
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium">开播巡逻间隔（秒）</p>
                    <p className="text-xs text-gray-500">建议 300 秒以上，避免请求过频</p>
                  </div>
                  <input
                    type="number"
                    value={loopTime}
                    onChange={(e) => setLoopTime(e.target.value)}
                    className="w-24 border border-gray-200 rounded-lg px-3 py-1.5 text-sm text-right"
                  />
                </div>

                <div className="pt-1">
                  <button
                    onClick={handleSaveRecordSettings}
                    className="px-4 py-2 rounded-lg text-sm bg-[#0067c0] text-white hover:bg-[#005a9e]"
                  >
                    保存录制设置
                  </button>
                </div>
              </div>

              {/* 卡片三：自动字幕导出设置 */}
              <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                  <div>
                    <h3 className="text-sm font-semibold text-gray-800">
                      自动导出 TXT 字幕设置（一句话一行）
                    </h3>
                    <p className="text-xs text-gray-500 mt-0.5">
                      导出的纯文字稿自动保存在视频同目录，方便阅读或发给 AI 总结
                    </p>
                  </div>
                  <label className="flex items-center gap-2 text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      checked={subConfig.enabled}
                      onChange={(e) => setSubConfig({ ...subConfig, enabled: e.target.checked })}
                      className="w-4 h-4 accent-[#0067c0]"
                    />
                    <span className="font-medium">录完自动生成</span>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <button
                    onClick={() => setSubConfig({ ...subConfig, engine: 'local' })}
                    className={`p-3 rounded-xl border text-left transition ${
                      subConfig.engine === 'local'
                        ? 'border-[#0067c0] bg-blue-50/50'
                        : 'border-gray-200 hover:bg-gray-50'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-medium text-sm">
                      <Cpu className="w-4 h-4 text-[#0067c0]" />
                      本地免费（faster-whisper）
                    </div>
                    <p className="text-xs text-gray-500 mt-1">
                      利用 NVIDIA 显卡免费加速，断网可用
                    </p>
                  </button>

                  <button
                    onClick={() => setSubConfig({ ...subConfig, engine: 'api' })}
                    className={`p-3 rounded-xl border text-left transition ${
                      subConfig.engine === 'api'
                        ? 'border-[#0067c0] bg-blue-50/50'
                        : 'border-gray-200 hover:bg-gray-50'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-medium text-sm">
                      <Cloud className="w-4 h-4 text-[#0067c0]" />
                      云端 API（OpenAI 兼容）
                    </div>
                    <p className="text-xs text-gray-500 mt-1">
                      不占本机显卡，自动切片上传，填 Key 即用
                    </p>
                  </button>
                </div>

                {subConfig.engine === 'local' && (
                  <div className="space-y-3 pt-1">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium">本地语音模型</p>
                        <p className="text-xs text-gray-500">首次运行自动下载至 models 文件夹</p>
                      </div>
                      <select
                        value={subConfig.local_model}
                        onChange={(e) => setSubConfig({ ...subConfig, local_model: e.target.value })}
                        className="border border-gray-200 rounded-lg px-3 py-1.5 text-sm"
                      >
                        <option value="large-v3-turbo">large-v3-turbo（约1.6GB · 推荐）</option>
                        <option value="medium">medium（约1.5GB · 均衡）</option>
                        <option value="small">small（约480MB · 轻量极快）</option>
                      </select>
                    </div>

                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium">运算设备</p>
                        <p className="text-xs text-gray-500">默认自动优先调用 NVIDIA 独立显卡</p>
                      </div>
                      <select
                        value={subConfig.local_device}
                        onChange={(e) => setSubConfig({ ...subConfig, local_device: e.target.value })}
                        className="border border-gray-200 rounded-lg px-3 py-1.5 text-sm"
                      >
                        <option value="auto">自动选择（优先 N 卡 CUDA）</option>
                        <option value="cuda">强制 NVIDIA CUDA</option>
                        <option value="cpu">仅使用 CPU</option>
                      </select>
                    </div>

                    <div>
                      <p className="text-sm font-medium mb-1">模型国内加速镜像</p>
                      <input
                        value={subConfig.hf_mirror}
                        onChange={(e) => setSubConfig({ ...subConfig, hf_mirror: e.target.value })}
                        placeholder="https://hf-mirror.com"
                        className="w-full border border-gray-200 rounded-lg px-3 py-1.5 text-sm"
                      />
                    </div>
                  </div>
                )}

                {subConfig.engine === 'api' && (
                  <div className="space-y-3 pt-1">
                    <div>
                      <p className="text-xs text-gray-500 mb-1.5">一键填入常用平台模板：</p>
                      <div className="flex flex-wrap gap-2">
                        {API_PRESETS.map((p) => (
                          <button
                            key={p.name}
                            onClick={() =>
                              setSubConfig({
                                ...subConfig,
                                api_base_url: p.baseUrl,
                                api_model: p.model,
                              })
                            }
                            className="px-2.5 py-1 rounded-md text-xs bg-gray-100 hover:bg-blue-50 hover:text-[#0067c0]"
                          >
                            {p.name}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <p className="text-sm font-medium mb-1">API 接口地址（Base URL）</p>
                      <input
                        value={subConfig.api_base_url}
                        onChange={(e) => setSubConfig({ ...subConfig, api_base_url: e.target.value })}
                        placeholder="https://api.siliconflow.cn/v1"
                        className="w-full border border-gray-200 rounded-lg px-3 py-1.5 text-sm"
                      />
                    </div>

                    <div>
                      <p className="text-sm font-medium mb-1">API Key</p>
                      <input
                        type="password"
                        value={subConfig.api_key}
                        onChange={(e) => setSubConfig({ ...subConfig, api_key: e.target.value })}
                        placeholder="粘贴你的 sk-... 密钥"
                        className="w-full border border-gray-200 rounded-lg px-3 py-1.5 text-sm"
                      />
                    </div>

                    <div>
                      <p className="text-sm font-medium mb-1">模型名称</p>
                      <input
                        value={subConfig.api_model}
                        onChange={(e) => setSubConfig({ ...subConfig, api_model: e.target.value })}
                        placeholder="FunAudioLLM/SenseVoiceSmall"
                        className="w-full border border-gray-200 rounded-lg px-3 py-1.5 text-sm"
                      />
                    </div>
                  </div>
                )}

                <div className="pt-1">
                  <button
                    onClick={handleSaveSubtitleSettings}
                    className="px-4 py-2 rounded-lg text-sm bg-[#0067c0] text-white hover:bg-[#005a9e]"
                  >
                    保存字幕设置
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* 单个添加弹窗 */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl w-full max-w-md p-5 shadow-xl">
            <div className="flex justify-between items-center mb-4">
              <h3 className="font-semibold">添加直播间</h3>
              <button onClick={() => setShowAddModal(false)}><X className="w-4 h-4" /></button>
            </div>
            <input
              value={singleUrl}
              onChange={(e) => setSingleUrl(e.target.value)}
              placeholder="粘贴抖音/B站/快手/小红书直播间链接..."
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm mb-3"
            />
            <div className="flex items-center justify-between mb-4">
              <span className="text-sm text-gray-600">录制画质</span>
              <select
                value={singleQuality}
                onChange={(e) => setSingleQuality(e.target.value)}
                className="border border-gray-200 rounded-lg px-3 py-1.5 text-sm"
              >
                <option value="原画">原画</option>
                <option value="超清">超清</option>
                <option value="高清">高清</option>
              </select>
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowAddModal(false)} className="px-4 py-2 text-sm rounded-lg hover:bg-gray-100">取消</button>
              <button onClick={handleAddSingle} className="px-4 py-2 text-sm rounded-lg bg-[#0067c0] text-white">确认添加</button>
            </div>
          </div>
        </div>
      )}

      {/* 批量添加弹窗 */}
      {showBatchModal && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl w-full max-w-lg p-5 shadow-xl">
            <div className="flex justify-between items-center mb-3">
              <h3 className="font-semibold">批量添加直播间</h3>
              <button onClick={() => setShowBatchModal(false)}><X className="w-4 h-4" /></button>
            </div>
            <p className="text-xs text-gray-500 mb-2">
              每行一个链接，支持原版语法：<code>超清,https://...</code> 或 <code>#https://...</code>（默认暂停）
            </p>
            <textarea
              rows={6}
              value={batchText}
              onChange={(e) => setBatchText(e.target.value)}
              placeholder="https://live.douyin.com/745964462470&#10;超清,https://live.bilibili.com/320"
              className="w-full border border-gray-200 rounded-lg p-3 text-sm font-mono mb-4"
            />
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowBatchModal(false)} className="px-4 py-2 text-sm rounded-lg hover:bg-gray-100">取消</button>
              <button onClick={handleBatchAdd} className="px-4 py-2 text-sm rounded-lg bg-[#0067c0] text-white">确认批量添加</button>
            </div>
          </div>
        </div>
      )}

      {/* 底部轻提示 */}
      {toast && (
        <div className="fixed bottom-5 right-5 bg-gray-900 text-white text-xs px-4 py-2.5 rounded-lg shadow-lg flex items-center gap-2 z-50">
          <CheckCircle2 className="w-4 h-4 text-green-400" />
          {toast}
        </div>
      )}
    </div>
  );
}
