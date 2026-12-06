const OFF_ICON = {
  16: "icons/off16.png",
  24: "icons/off24.png",
  32: "icons/off32.png",
  48: "icons/off48.png",
  128: "icons/off128.png",
};

const ON_ICON = {
  16: "icons/icon16.png",
  24: "icons/icon24.png",
  32: "icons/icon32.png",
  48: "icons/icon48.png",
  128: "icons/icon128.png",
};

export function actionIcon(on) {
  return on ? ON_ICON : OFF_ICON;
}
