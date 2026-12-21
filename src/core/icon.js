import checkIcon from "@material-symbols/svg-500/rounded/check.svg?raw";
import xIcon from "@material-symbols/svg-500/rounded/close.svg?raw";
import plusIcon from "@material-symbols/svg-500/rounded/add.svg?raw";
import gearIcon from "@material-symbols/svg-500/rounded/settings.svg?raw";
import caretDownIcon from "@material-symbols/svg-500/rounded/keyboard_arrow_down.svg?raw";
import caretUpDownIcon from "@material-symbols/svg-500/rounded/unfold_more.svg?raw";
import caretRightIcon from "@material-symbols/svg-500/rounded/keyboard_arrow_right.svg?raw";
import caretLeftIcon from "@material-symbols/svg-500/rounded/keyboard_arrow_left.svg?raw";
import caretUpIcon from "@material-symbols/svg-500/rounded/keyboard_arrow_up.svg?raw";
import imageIcon from "@material-symbols/svg-500/rounded/image.svg?raw";
import eyeIcon from "@material-symbols/svg-500/rounded/visibility.svg?raw";
import heartIcon from "@material-symbols/svg-500/rounded/favorite.svg?raw";
import resetIcon from "@material-symbols/svg-500/rounded/restart_alt.svg?raw";
import minusIcon from "@material-symbols/svg-500/rounded/remove.svg?raw";
import trashIcon from "@material-symbols/svg-500/rounded/delete.svg?raw";
import downloadIcon from "@material-symbols/svg-500/rounded/download.svg?raw";
import linkIcon from "@material-symbols/svg-500/rounded/link.svg?raw";
import gridViewIcon from "@material-symbols/svg-500/rounded/grid_view.svg?raw";
import clockIcon from "@material-symbols/svg-500/rounded/schedule.svg?raw";
import cloudIcon from "@material-symbols/svg-500/rounded/cloud.svg?raw";
import cloudDownloadIcon from "@material-symbols/svg-500/rounded/cloud_download.svg?raw";
import infoIcon from "@material-symbols/svg-500/rounded/info.svg?raw";
import xCircleIcon from "@material-symbols/svg-500/rounded/cancel.svg?raw";
import warningIcon from "@material-symbols/svg-500/rounded/warning.svg?raw";
import bugIcon from "@material-symbols/svg-500/rounded/bug_report.svg?raw";
import uploadIcon from "@material-symbols/svg-500/rounded/upload.svg?raw";
import checkSquareIcon from "@material-symbols/svg-500/rounded/check_box.svg?raw";
import imageBrokenIcon from "@material-symbols/svg-500/rounded/broken_image.svg?raw";
import arrowUpIcon from "@material-symbols/svg-500/rounded/arrow_upward.svg?raw";
import arrowDownIcon from "@material-symbols/svg-500/rounded/arrow_downward.svg?raw";
import refreshIcon from "@material-symbols/svg-500/rounded/refresh.svg?raw";
import globeIcon from "@material-symbols/svg-500/rounded/language.svg?raw";
import layersIcon from "@material-symbols/svg-500/rounded/layers.svg?raw";
import openWithIcon from "@material-symbols/svg-500/rounded/open_with.svg?raw";
import paletteIcon from "@material-symbols/svg-500/rounded/palette.svg?raw";
import brushIcon from "@material-symbols/svg-500/rounded/brush.svg?raw";
import wavesIcon from "@material-symbols/svg-500/rounded/airwave.svg?raw";
import sparkleIcon from "@material-symbols/svg-500/rounded/wand_stars.svg?raw";
import playCircleIcon from "@material-symbols/svg-500/rounded/play_circle.svg?raw";
import movieIcon from "@material-symbols/svg-500/rounded/movie.svg?raw";
import starIcon from "@material-symbols/svg-500/rounded/star.svg?raw";
import starFillIcon from "@material-symbols/svg-500/rounded/star-fill.svg?raw";
import cameraIcon from "@material-symbols/svg-500/rounded/photo_camera.svg?raw";
import editIcon from "@material-symbols/svg-500/rounded/edit.svg?raw";
import blockIcon from "@material-symbols/svg-500/rounded/block.svg?raw";
import dragHandleIcon from "@material-symbols/svg-500/rounded/drag_indicator.svg?raw";
import searchIcon from "@material-symbols/svg-500/rounded/search.svg?raw";
import openInNewIcon from "@material-symbols/svg-500/rounded/open_in_new.svg?raw";
import calculatorIcon from "@material-symbols/svg-500/rounded/calculate.svg?raw";
import copyIcon from "@material-symbols/svg-500/rounded/content_copy.svg?raw";
import bookmarkIcon from "@material-symbols/svg-500/rounded/bookmark.svg?raw";
import databaseIcon from "@material-symbols/svg-500/rounded/database.svg?raw";
import providerGoogleIcon from "../search/core/icons/google.svg?raw";
import providerDuckDuckGoIcon from "../search/core/icons/duckduckgo.svg?raw";
import providerBingIcon from "../search/core/icons/bing.svg?raw";
import providerBraveIcon from "../search/core/icons/brave.svg?raw";
import providerGoogleAIIcon from "../search/core/icons/google-ai.svg?raw";
import providerYouTubeIcon from "../search/core/icons/youtube.svg?raw";
import providerGitHubIcon from "../search/core/icons/github.svg?raw";
import providerRedditIcon from "../search/core/icons/reddit.svg?raw";
import providerPinterestIcon from "../search/core/icons/pinterest.svg?raw";
import providerSpotifyIcon from "../search/core/icons/spotify.svg?raw";

/**
 * Normalize an imported SVG string with explicit dimensions, `fill="currentColor"`
 * (when absent — Material Symbols omit fill by default), and optional inline style.
 * @param {string} svg
 * @param {number} [size=24]
 * @param {string} [style=""]
 * @returns {string}
 */
function withSize(svg, size = 24, style = "") {
  let out = svg
    .replace(/\s+width="[^"]*"/, "")
    .replace(/\s+height="[^"]*"/, "");
  const fillAttr = /\bfill=/.test(out) ? "" : ' fill="currentColor"';
  const styleAttr = style ? ` style="${style}"` : "";
  return out.replace(
    "<svg ",
    `<svg width="${size}" height="${size}"${fillAttr}${styleAttr} `,
  );
}

export const Icons = {
  particleCheck: withSize(checkIcon, 14),
  particleX: withSize(xIcon, 14),
  plus: withSize(plusIcon, 16),
  prohibit: withSize(blockIcon, 16),
  dragHandle: withSize(dragHandleIcon, 16),
  close: withSize(xIcon),
  settings: withSize(gearIcon),
  chevronDown: withSize(caretDownIcon),
  chevronUpDown: withSize(caretUpDownIcon),
  chevronRight: withSize(caretRightIcon, 32),
  chevronLeft: withSize(caretLeftIcon, 18),
  preview: withSize(eyeIcon, 18),
  eye: withSize(eyeIcon, 14),
  heart: withSize(heartIcon, 14),
  download: withSize(downloadIcon, 14),
  camera: withSize(cameraIcon, 14),
  reset: withSize(resetIcon),
  sliderDec: withSize(minusIcon),
  sliderInc: withSize(plusIcon),
  collectionRemove: withSize(trashIcon, 16),
  trash: withSize(trashIcon, 16),
  collectionDownload: withSize(downloadIcon, 16),
  collectionSource: withSize(linkIcon, 16),
  manageCollection: withSize(layersIcon),
  sidebar_wallpaper: withSize(imageIcon),
  sidebar_appearance: withSize(brushIcon),
  sidebar_widgets: withSize(gridViewIcon),
  sidebar_time: withSize(clockIcon),
  sidebar_weather: withSize(cloudIcon),
  sidebar_search: withSize(searchIcon),
  sidebar_info: withSize(infoIcon),
  notifInfo: withSize(infoIcon, 18),
  notifSuccess: withSize(checkIcon, 18),
  notifError: withSize(xCircleIcon, 18),
  notifWarning: withSize(warningIcon, 18),
  sidebar_debug: withSize(bugIcon),
  upload: withSize(uploadIcon, 20),
  selectMode: withSize(checkSquareIcon, 20),
  bulkDelete: withSize(trashIcon, 20),
  emptyCollection: withSize(imageBrokenIcon, 32),
  particleUp: withSize(arrowUpIcon, 14),
  particleDown: withSize(arrowDownIcon, 14),
  particleSettings: withSize(gearIcon, 14),
  particleEdit: withSize(editIcon, 16),
  particleDelete: withSize(trashIcon, 16),
  weather: withSize(cloudIcon, 16),
  cloudDownload: withSize(cloudDownloadIcon, 20),
  changeWallpaper: withSize(refreshIcon, 20),
  arrowClockwise: withSize(refreshIcon, 20),
  viewSource: withSize(linkIcon, 32),
  externalLink: withSize(openInNewIcon, 18),
  addToCollection: withSize(starIcon, 16),
  star: withSize(starIcon, 16),
  starFill: withSize(starFillIcon, 16),
  manageWallpaper: withSize(layersIcon, 32),
  language: withSize(globeIcon, 24, "transform: scale(1.2)"),
  exportSettings: withSize(uploadIcon, 32),
  importSettings: withSize(downloadIcon, 32),
  resetSettings: withSize(resetIcon, 32),
  arrangeWallpaper: withSize(openWithIcon, 18),
  filterSettings: withSize(paletteIcon, 18),
  colorPicker: withSize(paletteIcon, 18),
  wavySettings: withSize(wavesIcon, 18),
  parallaxSettings: withSize(openWithIcon, 18),
  particlesSettings: withSize(sparkleIcon, 18),
  onloadSettings: withSize(playCircleIcon, 18),
  videoBadge: withSize(movieIcon, 16),
  imageBadge: withSize(imageIcon, 16),
  addMore: withSize(plusIcon, 40),
  image: withSize(imageIcon),
  collection: withSize(layersIcon),
  search: withSize(searchIcon, 18),
  providerGoogle: withSize(providerGoogleIcon, 18),
  providerDuckDuckGo: withSize(providerDuckDuckGoIcon, 18),
  providerBing: withSize(providerBingIcon, 18),
  providerBrave: withSize(providerBraveIcon, 18),
  providerGoogleAI: withSize(providerGoogleAIIcon, 18),
  providerYouTube: withSize(providerYouTubeIcon, 18),
  providerGitHub: withSize(providerGitHubIcon, 18),
  providerReddit: withSize(providerRedditIcon, 18),
  providerPinterest: withSize(providerPinterestIcon, 18),
  providerSpotify: withSize(providerSpotifyIcon, 18),
  directUrl: withSize(globeIcon, 18),
  autocompleteBookmark: withSize(bookmarkIcon, 15),
  autocompleteHistory: withSize(clockIcon, 15),
  calculator: withSize(calculatorIcon, 18),
  storage: withSize(databaseIcon, 24),
  copy: withSize(copyIcon, 15),
  caretUpSmall: withSize(caretUpIcon, 9),
  caretDownSmall: withSize(caretDownIcon, 9),
};

export function renderIcons(rootNode = document) {
  if (!rootNode) return;
  const elements = rootNode.querySelectorAll("i[data-icon]");
  elements.forEach((el) => {
    const iconName = el.getAttribute("data-icon");
    if (Icons[iconName]) {
      el.innerHTML = Icons[iconName];
    }
  });
}
