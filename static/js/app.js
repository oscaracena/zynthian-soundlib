_ = console.info.bind(console);
__version = "v0.2";

// (c) 2025, Oscar Aceña

document.addEventListener('DOMContentLoaded', () => {
   const searchInput = document.getElementById('search-input');
   const categoryList = document.getElementById('category-list');
   const tagList = document.getElementById('tag-list');
   const tagContainer = document.getElementById('tags-container');
   const engineList = document.getElementById('engine-list');
   const clipList = document.getElementById('clip-list');
   const pianoInstrumentLabel = document.getElementById('selected-clip-display')

   const wavesurferInstances = [];
   const audioContext = new AudioContext();
   const clipsPerBatch = 10;
   let loadedData = {};
   let filteredData = null;
   let favorites = [];
   let userTags = {};
   let clipsToLoadForLazy = [];
   let activeWavesurfer = null;
   let lastSelectedClip = null;
   let currentClipIndex = 0;
   let currentCategory = null;
   let isLoadingClips = false;

   init();

   function init() {
      // connect some global events
      const menuBtn = document.getElementById("menu-btn");
      const importInput = document.getElementById('import-input');
      menuBtn.addEventListener("click", onToggleMenu);
      menuBtn.addEventListener("blur", (ev) => setTimeout(() => onToggleMenu(ev, false), 100));

      importInput.addEventListener("change", () => onImportUserData(importInput));
      document.getElementById("import-btn").addEventListener("click", () => {
         importInput.dataset.overwrite = true;
         importInput.click();
      });
      document.getElementById("import-append-btn").addEventListener("click", () => {
         importInput.dataset.overwrite = false;
         importInput.click();
      });
      document.getElementById("export-btn").addEventListener("click", onExportUserData);
      document.getElementById("clear-data-btn").addEventListener("click", onDeleteUserData);

      document.getElementById("search-clear").addEventListener("click", onClearSearch);
      searchInput.addEventListener('input', debounce((e) => { onUpdateSearch() }, 400));
      clipList.addEventListener('scroll', onClipsScroll);

      // retrieve presets database
      fetch('static/clips.json')
         .then(response => response.json())
         .then(data => {
            loadedData = data;
            const size = loadedData.meta.stats.clips.toLocaleString();
            searchInput.placeholder = `🔍 Start typing to search through ${size} presets...`;
            loadFavorites();
            loadUserTags();
            populateCategories(0, true);
         });

      createPiano();
   }

   function populateCategories(autoSelectIndex = null, addEmptyFavs = false) {
      const data = filteredData ?? loadedData;
      const categories = [...new Set(Object.values(data.engines).map(engine => engine.cat))];

      let hasFavorites = false;
      favorites.forEach(favId => {
         if (!getClipFromClipId(favId))
            return;
         hasFavorites = true;
      });
      if (hasFavorites || addEmptyFavs)
         categories.unshift("Favorites");

      categoryList.innerHTML = '';
      document.getElementById('category-count').textContent = `(${categories.length})`;

      categories.forEach(category => {
         const li = document.createElement('li');
         li.textContent = category;
         li.dataset.cat = category.toLowerCase();
         li.addEventListener('click', onCategoryClick);
         if (category == "Favorites")
            li.id = 'favorites-category';
         categoryList.appendChild(li);
      });

      // fill headers with number of engines, tags and presets to zero '(0)'
      if (categories.length == 0) {
         currentCategory = "";
         populateTags();
      }
      else {
         if (!hasFavorites && addEmptyFavs)
            autoSelectIndex++;
         if (autoSelectIndex !== null && categoryList.children.length >= autoSelectIndex + 1)
           categoryList.children[autoSelectIndex].click();
      }
   }

   function populateTags(autoSelectIndex = null) {
      const data = filteredData ?? loadedData;
      const tags = new Set();

      tagList.innerHTML = '';
      engineList.innerHTML = '';

      const upperTags = document.createElement("div");
      tagList.appendChild(upperTags);

      if (currentCategory != "Favorites") {
         const enginesInCategory = Object.keys(data.engines)
            .filter(key => data.engines[key].cat === currentCategory);

         enginesInCategory.forEach(engineName => {
            if (data.clips[engineName]) {
               Object.values(data.clips[engineName]).forEach(bank => {
                  Object.values(bank).forEach(clip => {
                     if (clip.tags)
                        clip.tags.forEach(tag => tags.add(tag));
                     });
                  });
            }
         });
      }
      else {
         const li = document.createElement('li');
         li.textContent = "All";
         li.addEventListener('click', () => onTagClick(li, "All"));
         upperTags.appendChild(li);

         favorites.forEach(favId => {
            getClipFromClipId(favId)?.tags.forEach(tag => tags.add(tag));
         });
      }

      let tagCount = 0;
      let engineCount = 0;
      let vtags = [...tags];
      vtags.sort().forEach(tag => {
         const li = document.createElement('li');
         li.textContent = tag;
         let searchTerm = tag;
         if (tag.startsWith("engine:")) {
            li.textContent = tag.replace("engine:", "");
            engineList.appendChild(li);
            engineCount++;
         }
         else {
            if (tag.startsWith("usr:")) {
               searchTerm = tag.replace("usr:", "");
               li.textContent = searchTerm;
               li.className = "user-tag";
               if (!vtags.includes(searchTerm))
                  upperTags.appendChild(li);
            }
            else
               tagList.appendChild(li);
            tagCount++;
         }
         li.addEventListener('click', (ev) => onTagClick(li, searchTerm));
      });

      if (tags.size == 0) {
         document.getElementById('clip-count').textContent = "(0)";
         clipList.innerHTML = '';
      }
      document.getElementById('tag-count').textContent = `(${tagCount})`;
      document.getElementById('engine-count').textContent = `(${engineCount})`;

      if (autoSelectIndex !== null) {
         if (currentCategory == "Favorites")
            tagList.querySelectorAll('li')[autoSelectIndex]?.click();
         else {
            engineList.children[autoSelectIndex]?.click()
               ?? tagList.children[autoSelectIndex]?.click();
         }
      }
   }

   function populateClips(selectedTag) {
      const data = filteredData ?? loadedData;
      let userTag = `usr:${selectedTag}`;

      wavesurferInstances.forEach(ws => ws.destroy());
      wavesurferInstances.length = 0;
      clipList.innerHTML = '';
      currentClipIndex = 0;
      isLoadingClips = false;

      clipsToLoadForLazy = [];
      if (currentCategory != "Favorites") {
         const enginesInCategory = Object.keys(data.engines)
            .filter(key => data.engines[key].cat === currentCategory);

         enginesInCategory.forEach(engineName => {
            if (data.clips[engineName]) {
               Object.entries(data.clips[engineName]).forEach(([bankName, bank]) => {
                  Object.entries(bank).forEach(([clipName, clip]) => {
                     if (clip.tags?.includes(selectedTag) || clip.tags?.includes(userTag))
                        clipsToLoadForLazy.push({ engineName, bankName, clipName, clip });
                  });
               });
            }
         });
      }
      else {
         const showAll = selectedTag == "All";
         favorites.forEach(favId => {
            const [engineName, bankName, clipName] = favId.split('||');
            const clip = data.clips[engineName]?.[bankName]?.[clipName];
            if (!clip)
               return
            if (showAll || clip.tags?.includes(selectedTag) || clip.tags?.includes(userTag))
               clipsToLoadForLazy.push({ engineName, bankName, clipName, clip });
         });
      }

      document.getElementById('clip-count').textContent = `(${clipsToLoadForLazy.length})`;
      loadNextClipBatch();
   }

   async function loadNextClipBatch() {
      if (isLoadingClips)
         return;
      isLoadingClips = true;

      const batch = clipsToLoadForLazy.slice(currentClipIndex, currentClipIndex + clipsPerBatch);
      currentClipIndex += clipsPerBatch;

      for (let i = 0; i < batch.length; i++) {
         const { engineName, bankName, clipName, clip } = batch[i];
         await createClipCard(i, engineName, bankName, clipName, clip);
      }

      isLoadingClips = false;
   }

   function filterData(searchTerm) {
      if (!searchTerm) {
         filteredData = null;
         return;
      }

      filteredData = {
         meta: loadedData.meta,
         songs: loadedData.songs,
         engines: {},
         clips: {},
      };

      for (const engine in loadedData.clips) {
         for (const bank in loadedData.clips[engine]) {
            for (const preset in loadedData.clips[engine][bank]) {
               const clip = loadedData.clips[engine][bank][preset];
               const tags = (clip.tags || []).join(' ');
               const searchString = `${engine} ${bank} ${preset} ${tags}`.toLowerCase();

               if (searchString.includes(searchTerm)) {
                  (filteredData.clips[engine] ??= {})[bank] ??= {};
                  filteredData.clips[engine][bank][preset] = clip;
                  filteredData.engines[engine] = loadedData.engines[engine];
               }
            }
         }
      }
   }

   async function createClipCard(index, engineName, bankName, clipName, clip) {
      const clipCard = document.createElement('li');
      clipCard.className = 'clip-item';

      const waveformContainer = document.createElement('div');
      waveformContainer.className = 'waveform-container';
      clipCard.appendChild(waveformContainer);

      const clipTitleContainer = document.createElement('div');
      const clipTitle = document.createElement('span');
      const clipIndex = currentClipIndex - clipsPerBatch + index + 1;
      const clipId = `${engineName}||${bankName}||${clipName}`;

      let clipNameExt = clipName;
      if (clip.note) {
         const suffix = `_${clip.note}`;
         if (clipName.endsWith(suffix))
            clipNameExt = clipName.slice(0, -suffix.length) + ` - ${flatToSharp(clip.note)}`;
      }

      clipTitle.textContent = `${clipIndex}. ${clipNameExt}`;
      clipTitle.className = 'clip-title';
      clipTitle.addEventListener("click", (ev) =>
         copyPresetId(ev.target, clipId, clipName, clip));
      clipTitleContainer.appendChild(clipTitle);

      const breadcrumbs = document.createElement('div');
      breadcrumbs.className = 'breadcrumbs';
      breadcrumbs.textContent = `${engineName} > ${bankName}`;
      clipTitleContainer.appendChild(breadcrumbs);

      const clipTagsContainer = document.createElement('div');
      clipTagsContainer.className = 'clip-tags';
      if (clip.tags)
         clip.tags.forEach(tag => addTagLink(tag, clipId, clipTagsContainer));

      addNewUserTagButton(clip, clipId, clipTagsContainer);
      clipTitleContainer.appendChild(clipTagsContainer);
      const clipInfo = document.createElement('div');

      clipInfo.className = 'clip-info';
      clipInfo.appendChild(clipTitleContainer);

      if (currentClipIndex <= clipsPerBatch) {
         await loadWaveform(waveformContainer, clipCard, clip, engineName, bankName, clipName, clipInfo);
      } else {
            const placeholder = document.createElement('div');
            placeholder.className = 'waveform-placeholder';
            placeholder.textContent = 'Click to load waveform';
            placeholder.onclick = async (e) => {
               e.stopPropagation();
               placeholder.textContent = 'Loading...';
               await loadWaveform(waveformContainer, clipCard, clip, engineName, bankName, clipName, clipInfo);
               placeholder.remove();
            };
            waveformContainer.appendChild(placeholder);
      }

      clipCard.appendChild(clipInfo);
      clipList.appendChild(clipCard);
   }

   function addTagLink(tag, clipId, container) {
      const tagLink = document.createElement('a');
      tagLink.textContent = tag;

      let removeTagBtn = null;
      if (tag.startsWith("usr:")) {
         tagLink.classList.add("user-tag");
         tagLink.textContent = tag.replace("usr:", "");

         removeTagBtn = document.createElement('span');
         removeTagBtn.textContent = '✕';
         removeTagBtn.className = "remove-tag-btn";
         tagLink.appendChild(removeTagBtn);
      }
      tagLink.href = '#';
      tagLink.onclick = (ev) => {
         ev.preventDefault();
         ev.stopPropagation();
         if (!tagLink.classList.contains("editable"))
            searchByTag(tag);
         else {
            removeUserTag(clipId, tag);
            tagLink.remove();
         }
      };
      // add link before the "add new tag" button
      container.insertBefore(tagLink, container.querySelector(':scope > span'))
   }

   async function loadWaveform(wsContainer, clipCard, clip, engineName, bankName, clipName, clipInfo) {
      clipInfo.querySelector('.clip-buttons')?.remove();

      const wavesurfer = WaveSurfer.create({
         container: wsContainer,
         waveColor: '#ddd',
         progressColor: '#00aaff',
         height: 60,
         barWidth: 2,
         barRadius: 1,
         backend: 'WebAudio',
         preservesPitch: false,
         audioContext: audioContext,
      });
      wavesurferInstances.push(wavesurfer);

      wavesurfer.on('play', () => {
         playPauseButton.textContent = '⏸';
         selectClip(clipCard, wavesurfer, engineName, bankName, clipName)
      });
      wavesurfer.on('pause', () => {
         playPauseButton.textContent = '▶'
      });
      wavesurfer.on('ready', () => {
         if (!activeWavesurfer)
            selectClip(clipCard, wavesurfer, engineName, bankName, clipName)
      });

      clipCard.addEventListener("click", (ev) => {
         selectClip(clipCard, wavesurfer, engineName, bankName, clipName);
      });

      wsContainer.addEventListener('click', (e) => {
         wavesurfer.play();
      });

      const buttonsContainer = document.createElement('div');
      buttonsContainer.className = 'clip-buttons-container';

      const buttonRow1 = document.createElement('div');
      buttonRow1.className = 'clip-buttons';
      buttonsContainer.appendChild(buttonRow1);

      const playPauseButton = document.createElement('button');
      playPauseButton.textContent = '▶';
      playPauseButton.title = 'Play/Pause';
      playPauseButton.onclick = () => wavesurfer.playPause();
      buttonRow1.appendChild(playPauseButton);

      const playFromStartButton = document.createElement('button');
      playFromStartButton.textContent = '⟲';
      playFromStartButton.title = 'Play from Beginning';
      playFromStartButton.onclick = () => {
         wavesurfer.seekTo(0);
         wavesurfer.play();
      };
      buttonRow1.appendChild(playFromStartButton);

      const favoriteButton = document.createElement('button');
      const clipId = `${engineName}||${bankName}||${clipName}`;
      const isFav = favorites.includes(clipId);
      favoriteButton.textContent = '❤';
      favoriteButton.title = 'Toggle Favorite';
      favoriteButton.className = isFav ? 'favorite active' : 'favorite';
      favoriteButton.onclick = (ev) => {
         ev.stopPropagation();
         onToggleFavorite(favoriteButton, clipId);
      };
      buttonRow1.appendChild(favoriteButton);

      const editButton = document.createElement('button');
      editButton.textContent = '🖉';
      editButton.title = 'Edit preset';
      editButton.classList.add("edit-preset-btn");
      editButton.onclick = () => {
         for (const item of clipCard.querySelectorAll(".clip-tags a.user-tag"))
            item.classList.toggle("editable");
         editButton.classList.toggle("active");
      };
      buttonRow1.appendChild(editButton);

      const buttonRow2 = document.createElement('div');
      buttonRow2.className = 'clip-buttons';

      let btnA = null;
      if (clip.song) {
         await loadSoundFile(wavesurfer, `static/${clip.song}`);
         btnA = createSongButton("A", clip.note, wavesurfer, clip.song, buttonRow2);
      }
      else if (clip.A) {
         await loadSoundFile(wavesurfer, `static/${clip.A}`);
         btnA = createSongButton("A", loadedData.songs.A.notes, wavesurfer, clip.A, buttonRow2);
         createSongButton("B", loadedData.songs.B.notes, wavesurfer, clip.B, buttonRow2);
         createSongButton("C", loadedData.songs.C.notes, wavesurfer, clip.C, buttonRow2);
      }

      btnA?.classList.add('active');
      buttonsContainer.appendChild(buttonRow2);
      clipInfo.appendChild(buttonsContainer);
   }

   // ==============================================================================================
   // utility & helper functions

   async function loadSoundFile(ws, path) {
      const container = ws.options.container;
      try {
         await ws.load(path);
         container.classList.remove("load-error");
         [...container.children].forEach(child => child.classList.remove("hidden"));
      } catch (err) {
         console.error(err);
         container.classList.add("load-error");
         [...container.children].forEach(child => child.classList.add("hidden"));
      }
   }

   function loadFavorites() {
      favorites = JSON.parse(localStorage.getItem('favorites')) || [];
   }

   function saveFavorites() {
      localStorage.setItem('favorites', JSON.stringify(favorites));
   }

   function loadUserTags() {
      userTags = JSON.parse(localStorage.getItem('user-tags')) || {};

      for (const engine in loadedData.clips) {
         for (const bank in loadedData.clips[engine]) {
            for (const preset in loadedData.clips[engine][bank]) {
               const clip = loadedData.clips[engine][bank][preset];
               const clipId = `${engine}||${bank}||${preset}`;
               for (const t of (userTags[clipId] || [])) {
                  if (!clip.tags.includes(t))
                     clip.tags.push(t);
               }
            }
         }
      }
   }

   function saveUserTags() {
      localStorage.setItem('user-tags', JSON.stringify(userTags));
   }

   function removeUserTag(clipId, tag) {
      if (removeFromList(userTags[clipId] || [], tag)) {
         if (userTags[clipId].length == 0)
            delete userTags[clipId];
         const clip = getClipFromClipId(clipId);
         if (clip)
            removeFromList(clip.tags, tag);
         saveUserTags();
      }
   }

   function removeFromList(list, item) {
      const index = list.indexOf(item);
      if (index > -1) {
         list.splice(index, 1);
         return true;
      }
      return false;
   }

   function getClipFromClipId(clipId) {
      const data = filteredData ?? loadedData;
      const [engineName, bankName, clipName] = clipId.split('||');
      return data.clips[engineName]?.[bankName]?.[clipName];
   }

   function flatToSharp(note) {
      // Convert flats to sharps (e.g., Eb2 -> D#2)
      return note.replace(/([A-G])b(\d)/, (match, p1, p2) => {
         const flatsToSharps = {
               'Ab': 'G#', 'Bb': 'A#', 'Cb': 'B', 'Db': 'C#', 'Eb': 'D#', 'Fb': 'E', 'Gb': 'F#' };
         const flat = p1 + 'b';
         return (flatsToSharps[flat] || flat) + p2;
      });
   }

   function showTooltip(elem, text) {
      const tooltip = document.createElement('span');
      tooltip.className = 'floating-tooltip';
      tooltip.textContent = text;
      document.body.appendChild(tooltip);
      const rect = elem.getBoundingClientRect();
      tooltip.style.left = `${rect.left + rect.width / 2}px`;
      tooltip.style.top = `${rect.top - 30}px`;
      setTimeout(() => {tooltip.remove();}, 1200);
   }

   function selectClip(clipCard, wavesurfer, engine, bank, clip) {
      if (lastSelectedClip)
            lastSelectedClip.classList.remove('selected');
      clipCard.classList.add('selected');
      lastSelectedClip = clipCard;
      activeWavesurfer = wavesurfer;

      wavesurferInstances.forEach(ws => {
         if (ws !== activeWavesurfer)
            ws.stop();
      });

      const clipDisplayName = `${engine} > ${bank} > ${clip}`;
      pianoInstrumentLabel.textContent = clipDisplayName;
   }

   function createSongButton(name, title, wave, path, parent) {
      const btn = document.createElement('button');
      btn.textContent = name;
      btn.title = title;
      btn.onclick = (ev) => {
         loadSoundFile(wave, `static/${path}`);
         wave.seekTo(0);
         if (navigator.clipboard && ev.shiftKey) {
            path = path.split('/').pop();
            navigator.clipboard.writeText(path).then(() => {
               showTooltip(btn, "Filename copied!");
               console.info(path);
            });
         }
         setActiveButton(parent, btn);
      }

      parent.appendChild(btn);
      return btn;
   }

   function addNewUserTagButton(clip, clipId, parent) {
      const btn = document.createElement("a");
      btn.textContent = "+";
      btn.title = "Add a new tag to this preset";
      btn.className = "add-tag";
      btn.contentEditable = true;
      btn.href = '#';

      const onFinishEditing = (ev) => {
         const newTag = btn.textContent.trim()
         const newUsrTag = `usr:${newTag}`;
         btn.textContent = "+";
         btn.blur();

         if (newTag.length === 0 || newTag === "+"
               || clip.tags.indexOf(newTag) > -1
               || clip.tags.indexOf(newUsrTag) > -1)
            return;

         addTagLink(newUsrTag, clipId, parent)
         addNewTag(clip, clipId, newUsrTag);
      };

      btn.onclick = () => {
         btn.textContent = "";

         const editBtn = parent.parentNode.parentNode.querySelector(".edit-preset-btn");
         if (editBtn.classList.contains("active"))
            editBtn.click();
      };

      btn.addEventListener("blur", onFinishEditing);
      btn.addEventListener("keydown", (ev) => {
         if (ev.key !== "Enter")
            return;
         ev.preventDefault();
         ev.stopPropagation();
         onFinishEditing(ev);
      });

      // See: https://stackoverflow.com/q/34354085/870503
      const holder = document.createElement("span");
      holder.append("\u200B", btn, "\u200B");
      parent.appendChild(holder);
   }

   function addNewTag(clip, clipId, tag) {
      clip.tags.push(tag);
      (userTags[clipId] ??= []).push(tag);
      saveUserTags();
   }

   function searchByTag(tag) {
      // if tag is not an engine, use it as search key
      if (!tag.startsWith("engine:")) {
         if (tag.startsWith("usr:"))
            tag = tag.replace("usr:", "");
         searchInput.value = tag;
         searchInput.dispatchEvent(new Event('input'));
         return;
      }

      // if tag is an engine, then just select it
      const searchTag = tag.replace("engine:", "");
      const tagElements = engineList.querySelectorAll('li');
      tagElements.forEach(tagEl => {
         if (tagEl.textContent === searchTag) {
            tagEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
            tagEl.click();
         }
      });
   }

   function setActiveButton(container, activeButton) {
      const allButtons = container.querySelectorAll('button');
      allButtons.forEach(btn => btn.classList.remove('active'));
      activeButton.classList.add('active');
   }

   function copyPresetId(target, presetId, preset, clip) {
      if (clip.note) {
         if (preset.endsWith(`_${clip.note}`))
            preset = preset.slice(0, -(`_${clip.note}`).length);
      }
      if (clip.note)
         presetId += `||${clip.note}`;

      navigator.clipboard.writeText(presetId).then(() => {
         showTooltip(target, "Preset name copied!");
      });
      console.info(`Copied: ${presetId}`);
   }

   function debounce(func, delay) {
      let timeout;
      return function(...args) {
         const context = this;
         clearTimeout(timeout);
         timeout = setTimeout(() => func.apply(context, args), delay);
      };
   }

   function createPiano() {
      const pianoContainer = document.getElementById('piano-keyboard');

      const keys = [
         { type: 'white', note: 'C' }, { type: 'black', note: 'C#' },
         { type: 'white', note: 'D' }, { type: 'black', note: 'D#' },
         { type: 'white', note: 'E' },
         { type: 'white', note: 'F' }, { type: 'black', note: 'F#' },
         { type: 'white', note: 'G' }, { type: 'black', note: 'G#' },
         { type: 'white', note: 'A' }, { type: 'black', note: 'A#' },
         { type: 'white', note: 'B' }
      ];

      const pianoKeysContainer = document.createElement('div');
      pianoKeysContainer.className = 'piano-keys';

      let keyIndex = 0;
      for (let octave = 0; octave < 2; octave++) {
         keys.forEach(key => {
               const keyElement = document.createElement('div');
               keyElement.classList.add('key', key.type);
               keyElement.dataset.keyIndex = keyIndex++;
               keyElement.addEventListener('mousedown', onPianoPlayNote);
               keyElement.addEventListener('mouseup', onPianoStopNote);
               keyElement.addEventListener('mouseleave', onPianoStopNote);
               pianoKeysContainer.appendChild(keyElement);
         });
      }
      // Add one more C key to complete the second octave
      const finalKey = document.createElement('div');
      finalKey.classList.add('key', 'white');
      finalKey.dataset.keyIndex = keyIndex;
      finalKey.addEventListener('mousedown', onPianoPlayNote);
      finalKey.addEventListener('mouseup', onPianoStopNote);
      finalKey.addEventListener('mouseleave', onPianoStopNote);
      pianoKeysContainer.appendChild(finalKey);
      pianoContainer.appendChild(pianoKeysContainer);

      const togglePianoBtn = document.getElementById('toggle-piano');
      togglePianoBtn.addEventListener('click', () => {
         const isHidden = pianoContainer.classList.toggle('hidden');
         togglePianoBtn.textContent = isHidden ? 'Show' : 'Hide';
         document.body.style.paddingBottom = isHidden ? '1em' : '140px';
      });
   }

   // ==============================================================================================
   // common event listeners

   function onCategoryClick(ev) {
      const currentActive = categoryList.querySelector('.active');
      if (currentActive)
         currentActive.classList.remove('active');
      const item = ev.target;
      item.classList.add('active');

      currentCategory = item.textContent;
      populateTags(0);
   }

   function onTagClick(item, tag) {
      const currentActive = tagContainer.querySelector('.active');
      if (currentActive)
         currentActive.classList.remove('active');
      item.classList.add('active');

      populateClips(tag);
   }

   function onToggleFavorite(btn, clipId) {
      if (favorites.includes(clipId)) {
         favorites = favorites.filter(id => id !== clipId);
         btn.classList.remove('active');
      } else {
         favorites.push(clipId);
         btn.classList.add('active');
      }
      saveFavorites();
   }

   function onPianoPlayNote(e) {
      if (!activeWavesurfer)
         return;

      const keyIndex = parseInt(e.target.dataset.keyIndex, 10);
      // Calculate playback rate based on a C4 root note (keyIndex 0)
      const playbackRate = Math.pow(2, (keyIndex - 12) / 12);
      activeWavesurfer.setPlaybackRate(playbackRate);
      activeWavesurfer.play(0.17);
   }

   function onPianoStopNote() {
      if (activeWavesurfer)
         activeWavesurfer.stop();
   }

   function onUpdateSearch() {
      const searchTerm = searchInput.value.toLowerCase().trim();
      filterData(searchTerm);
      populateCategories(0);
      searchInput.className = searchTerm.trim().length !== 0 ? "searching" : "";
   }

   function onClearSearch() {
      searchInput.value = '';
      searchInput.className = '';
      searchInput.dispatchEvent(new Event('input'));
   }

   function onClipsScroll() {
      if (!isLoadingClips && currentClipIndex < clipsToLoadForLazy.length &&
            clipList.scrollTop + clipList.clientHeight >= clipList.scrollHeight - 200)
         loadNextClipBatch();
   }

   function onToggleMenu(ev, forcedShown = null) {
      const menu = document.getElementById("menu");
      const button = document.getElementById("menu-btn");
      if (forcedShown !== null) {
         if (forcedShown) {
            menu.classList.add("show");
            button.classList.add("show");
         }
         else {
            menu.classList.remove("show");
            button.classList.remove("show");
         }
         return;
      }
      menu.classList.toggle("show");
      button.classList.toggle("show");
   }

   function onImportUserData(input) {
      const file = input.files[0];
      const overwrite = input.dataset.overwrite == "true";
      if (!file) return;

      input.value = "";
      const reader = new FileReader();
      reader.onload = function(ev) {
         try {
            data = JSON.parse(ev.target.result);
            if (overwrite) {
               const msg = "Importing this file will overwrite your current data. " +
                  "Do you want to continue?";
               if (!confirm(msg))
                  return;
            }

            if (data.favorites) {
               if (overwrite)
                  favorites = data.favorites;
               else
                  favorites = [...new Set([...favorites, ...data.favorites])];
               saveFavorites();
            }

            if (data.userTags) {
               if (overwrite)
                  userTags = data.userTags;
               else {
                  const allKeys = new Set([...Object.keys(userTags), ...Object.keys(data.userTags)]);
                  const allUserTags = {};

                  for (const key of allKeys) {
                     const tags1 = userTags[key] || [];
                     const tags2 = data.userTags[key] || [];
                     allUserTags[key] = [...new Set([...tags1, ...tags2])];
                  }
                  userTags = allUserTags;
               }
               saveUserTags();
            }

            alert("User data imported successfully!");
            document.location.reload();
         } catch (err) {
            alert(`ERROR: ${err}.`);
         }
      };
      reader.readAsText(file);
   }

   function onExportUserData() {
      const data = {
         "app": location.href,
         "date": new Date(),
         "version": __version,
         "favorites": favorites,
         "userTags": userTags,
      };

      const jsonStr = JSON.stringify(data, null, 2);
      const blob = new Blob([jsonStr], { type: "application/json" });
      const url = URL.createObjectURL(blob);

      const a = document.createElement("a");
      a.href = url;
      a.download = "zynthian-soundlib.json";
      a.click();

      URL.revokeObjectURL(url); // liberar memoria
   }

   function onDeleteUserData() {
      const msg = "This action will remove all your user data! " +
         "Do you want to continue?";
      if (!confirm(msg))
         return;

      favorites = [];
      userTags = {};
      saveFavorites();
      saveUserTags();
      document.location.reload();
   }

});
