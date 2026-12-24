const geometry = {
  size: 'backgroundSize',
  position: 'backgroundPosition',
  repeat: 'backgroundRepeat',
  attachment: 'backgroundAttachment',
};
const properties = ['image', 'color', ...Object.keys(geometry)];
const wallpaperPair = /,\s*(url\("(?:[^"\\]|\\.)*"\))$/u;
const observedAttributes = ['class', 'style', 'hidden', 'data-huijing-wallpaper-weather-override', 'data-huijing-v2-paint'];

function readWallpaper(native, chat, normalizeColor) {
  // HuiJing puts the wallpaper URL after its weather layer. Read the
  // computed declaration, retaining any commas inside a data or external URL.
  const wallpaper = chat?.backgroundImage.match(wallpaperPair)?.[1];
  const chatColor = chat?.backgroundColor;
  const chatTint = chat?.getPropertyValue('--SmartThemeChatTintColor').trim();
  const configuredWeather = chat?.getPropertyValue('--huijing-wallpaper-weather-image').trim();
  const solid = /^rgb\(/u.test(chatColor) && (!!configuredWeather || chatColor !== normalizeColor(chatTint));
  const useChat = chat && chat.display !== 'none' && (wallpaper || solid);
  const source = useChat ? chat : native;
  if (!source || source.display === 'none') return {};

  const background = {
    image: useChat ? wallpaper ?? 'none' : native.backgroundImage,
    color: useChat && !solid ? '' : source.backgroundColor,
  };
  if (background.color === 'transparent' || background.color === 'rgba(0, 0, 0, 0)') background.color = '';
  for (const [key, name] of Object.entries(geometry)) {
    // A single computed list value repeats across layers. Otherwise use the
    // geometry for the second layer, with weather in the first slot.
    const values = source[name]?.split(',').map(value => value.trim()) ?? [];
    background[key] = useChat ? values[wallpaper && values.length > 1 ? 1 : 0] : source[name];
  }
  return background;
}

export function followJinghaiWallpaper(host, Observer) {
  const doc = host.ownerDocument;
  const view = doc?.defaultView;
  if (!view?.getComputedStyle || !host.style?.setProperty) return () => {};
  const colorStyle = doc.createElement('span').style;
  function normalizeColor(value) {
    colorStyle.color = '';
    colorStyle.color = value;
    return colorStyle.color;
  }

  let native, chat, shell, disposed = false;
  const observer = Observer && new Observer(sync);
  function watchSources() {
    observer?.disconnect();
    for (const node of [doc.documentElement, doc.body, shell, native, chat].filter(Boolean)) {
      observer?.observe(node, { attributes:true, attributeFilter:observedAttributes,
        childList:node !== native && node !== chat });
    }
    if (doc.head) observer?.observe(doc.head, { childList:true, subtree:true, characterData:true,
      attributes:true, attributeFilter:['href', 'media', 'disabled'] });
  }

  function sync() {
    if (disposed) return;
    if (!host.isConnected) { dispose(); return; }
    const nextNative = doc.querySelector('#bg1');
    const nextChat = doc.querySelector('#sheld > #chat');
    const nextShell = doc.querySelector('#sheld');
    if (native !== nextNative || chat !== nextChat || shell !== nextShell) {
      native?.removeEventListener('transitionend', sync);
      native = nextNative;
      chat = nextChat;
      shell = nextShell;
      native?.addEventListener('transitionend', sync);
      watchSources();
    }
    const background = readWallpaper(native && view.getComputedStyle(native), chat && view.getComputedStyle(chat), normalizeColor);
    for (const key of properties) {
      const property = '--lt-jinghai-' + key;
      const value = background[key] || '';
      if (host.style.getPropertyValue(property) === value) continue;
      if (value) host.style.setProperty(property, value);
      else host.style.removeProperty(property);
    }
  }

  function onStylesheetLoad(event) {
    if (event.target.matches?.('link[rel="stylesheet"]')) sync();
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    observer?.disconnect();
    native?.removeEventListener('transitionend', sync);
    doc.removeEventListener('load', onStylesheetLoad, true);
    view.removeEventListener('resize', sync);
    for (const key of properties) host.style.removeProperty('--lt-jinghai-' + key);
  }

  doc.addEventListener('load', onStylesheetLoad, true);
  view.addEventListener('resize', sync);
  sync();
  return dispose;
}
