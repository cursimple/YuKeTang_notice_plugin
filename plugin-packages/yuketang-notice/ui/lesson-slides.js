import {sdk, esc, icon, sheet, toast, friendlyTime} from './shared.js';
import {sessionFetch} from './session-network.js';
import {lessonSlidesApi} from './lesson-slides-api.js';
import {COURSEWARE_PROGRESS_HINT, coursewareOfficialUrl} from './courseware-api.js';

function createSessionRunner() {
  const startData = sdk.state.data;
  const sameSession = () => {
    const current = sdk.state.data;
    return current.loginState === 'logged_in' && current.sessionRevision === startData.sessionRevision &&
      current.account?.id === startData.account?.id && current.settings?.site === startData.settings?.site;
  };
  const fetcher = sessionFetch(sdk);
  let request, exportId, disposed = false, closePage, unsubscribe;

  const api = () => lessonSlidesApi({
    site: startData.settings?.site,
    fetcher,
    signal: request.signal,
    csrf: () => sdk.request('web.cookie', {name: 'csrftoken'}),
  });

  const stopExport = () => {
    const id = exportId;
    exportId = undefined;
    if (id) sdk.request('media.cancelSlideExport', {exportId: id}).catch(() => {});
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    request?.abort();
    stopExport();
    window.removeEventListener('pagehide', dispose);
    window.removeEventListener('cursimple-visibility', onVisibility);
    window.removeEventListener('cursimple-export-progress', onProgress);
    unsubscribe?.();
  };

  const onVisibility = event => { if (!event.detail?.visible) closePage?.(); };
  const onProgress = event => {
    if (!exportId || event.detail?.id !== exportId) return;
    const status = document.getElementById('slides-export-status');
    if (status) status.textContent = `已处理 ${event.detail.completed} / ${status.dataset.total} 页`;
  };

  window.addEventListener('pagehide', dispose);
  window.addEventListener('cursimple-visibility', onVisibility);
  window.addEventListener('cursimple-export-progress', onProgress);
  unsubscribe = sdk.subscribe(() => { if (!sameSession()) closePage?.(); });

  const backButton = label => `<button class="nav-row" id="slides-back">${icon('back')}<span class="row-copy">${esc(label)}</span></button>`;

  function show(title, body, bind, back, label = '返回', isBack = false) {
    if (disposed) return;
    sheet(title, (back ? backButton(label) : '') + body, (root, close) => {
      closePage = close;
      if (back) root.querySelector('#slides-back').onclick = back;
      bind?.(root);
    }, {back: isBack, onClose: dispose});
  }

  async function load(title, get, render, retry, back, label, existing = null) {
    request?.abort();
    const controller = new AbortController();
    request = controller;
    const timeout = setTimeout(() => controller.abort('timeout'), 22000);
    if (!existing) {
      show(title, '<div class="inline-status" role="status"><span class="spinner"></span><span>正在读取课件…</span></div>', null, back, label);
    }
    try {
      const result = await get(api());
      if (!disposed && request === controller && !controller.signal.aborted && sameSession()) render(result);
    } catch (error) {
      if (disposed || request !== controller || (controller.signal.aborted && controller.signal.reason !== 'timeout')) return;
      const message = controller.signal.aborted ? '读取超时，请重试' : error.message || '资料读取失败';
      if (existing) {
        existing.disabled = false;
        existing.textContent = '继续加载';
        toast(message, 'err');
      } else {
        show(title, `<p class="banner err" role="alert">${esc(message)}</p><button class="secondary wide" id="slides-retry">${icon('refresh')}重试</button>`,
          root => { root.querySelector('#slides-retry').onclick = retry; }, back, label);
      }
    } finally { clearTimeout(timeout); }
  }

  function runExport({title, key, format, fetchPages, back, backLabel}) {
    const cancelAndBack = () => { stopExport(); back(); };
    load(title, fetchPages, slides => {
      if (!slides.length || slides.some(page => !page.url) || slides.length > 200) {
        const message = !slides.length ? '这份课件暂时没有页面'
          : slides.length > 200 ? '这份课件超过 200 页，暂时无法导出' : '部分页面尚未开放，无法导出完整课件';
        show(title, `<p class="banner err" role="alert">${esc(message)}</p>`, null, cancelAndBack, backLabel);
        return;
      }
      const id = `slides_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      exportId = id;
      show(title, `<div class="export-progress"><span class="spinner"></span><p id="slides-export-status" data-total="${slides.length}" aria-live="polite">已处理 0 / ${slides.length} 页</p></div>
        <button class="secondary wide" id="slides-cancel">取消导出</button>`, root => {
        root.querySelector('#slides-cancel').onclick = cancelAndBack;
      }, cancelAndBack, backLabel);
      sdk.request('media.exportSlides', {
        exportId: id, format, key, name: title, pages: slides.map(page => page.url),
      }).then(entry => {
        if (disposed || exportId !== id) return;
        exportId = undefined;
        const savedActions = `<div class="att-actions">${format === 'pdf' ? `<button class="tonal small" id="slides-open">${icon('eye')}预览 PDF</button>` : ''}<button class="primary small" id="slides-share">${icon('external')}分享文件</button></div>`;
        show(title, `<p class="banner ok" role="status">已保存到「设置 → 下载记录」</p>${savedActions}`, root => {
          for (const [button, command] of [['slides-open', 'media.openSaved'], ['slides-share', 'media.shareSaved']]) {
            const control = root.querySelector(`#${button}`);
            if (control) control.onclick = () => sdk.request(command, {id: entry.id}).catch(error => toast(error.message, 'err'));
          }
        }, cancelAndBack, backLabel);
      }).catch(error => {
        if (disposed || exportId !== id) return;
        exportId = undefined;
        show(title, `<p class="banner err" role="alert">${esc(error.message || '下载失败')}</p><button class="secondary wide" id="slides-retry">${icon('refresh')}重试</button>`,
          root => { root.querySelector('#slides-retry').onclick = () => runExport({title, key, format, fetchPages, back, backLabel}); }, cancelAndBack, backLabel);
      });
    }, () => runExport({title, key, format, fetchPages, back, backLabel}), cancelAndBack, backLabel);
  }

  return {startData, fetcher, show, load, runExport, stopExport, isDisposed: () => disposed, abort: () => request?.abort()};
}

/** Open bottom sheet for a classroom lesson (type=14): preview slides or export PDF / ZIP. */
export function openLessonSheet(course, lesson) {
  const runner = createSessionRunner();

  function showPresentations(isBack = false) {
    runner.load(lesson.title, service => service.presentations(course, lesson), presentations => {
      const supported = sdk.capabilities?.slideExport;
      const note = supported ? '' : '<p class="banner info">更新课简后可导出 PDF 和图片 ZIP；当前仍可直接预览。</p>';
      const body = presentations.length ? presentations.map((item, index) => `
        <div class="att">
          <div class="att-head">
            ${item.cover ? `<img class="pres-cover" src="${esc(item.cover)}" alt="" loading="lazy" referrerpolicy="origin" data-soft-img>` : `<span class="type-tile">${icon('file')}</span>`}
            <span class="row-copy">
              <span class="att-name">${esc(item.title)}</span>
              ${item.totalCount ? `<small class="att-meta">共 ${item.totalCount} 页</small>` : ''}
            </span>
          </div>
          <div class="pres-actions">
            <button class="tonal small" data-preview="${index}">${icon('eye')}预览</button>
            <button class="secondary small" data-pdf="${index}" ${supported ? '' : 'disabled'}>${icon('download')}PDF</button>
            <button class="secondary small" data-zip="${index}" ${supported ? '' : 'disabled'}>${icon('download')}图片 ZIP</button>
          </div>
        </div>`).join('')
        : '<div class="empty"><div class="orb">' + icon('file') + '</div><p>雨课堂暂未提供这节课的课件</p></div>';
      runner.show(lesson.title, `${note}${presentations.length ? `<div class="group">${body}</div>` : body}`, root => {
        root.querySelectorAll('img[data-soft-img]').forEach(img => img.addEventListener('error', () => {
          if (!img.dataset.retriedNoRef) {
            img.dataset.retriedNoRef = '1';
            img.referrerPolicy = 'no-referrer';
            const src = img.getAttribute('src');
            if (src) { img.src = src; return; }
          }
          const fallback = document.createElement('span');
          fallback.className = 'type-tile';
          fallback.innerHTML = icon('file');
          img.replaceWith(fallback);
        }));
        root.querySelectorAll('[data-preview]').forEach(button => {
          button.onclick = async () => {
            const presentation = presentations[Number(button.dataset.preview)];
            button.disabled = true;
            try {
              const {openCoursewareReader} = await import('./courseware-reader.js');
              if (runner.isDisposed()) return;
              openCoursewareReader({title: presentation.title}, {
                showOfficial: false,
                backLabel: '返回课件列表',
                loadPages: async signal => {
                  const service = lessonSlidesApi({
                    site: runner.startData.settings?.site,
                    fetcher: runner.fetcher,
                    signal,
                    csrf: () => sdk.request('web.cookie', {name: 'csrftoken'}),
                  });
                  const pages = await service.pages(course, lesson, presentation);
                  const available = pages.filter(p => p.url);
                  if (!available.length) throw new Error('这份课件暂时没有可预览的页面');
                  return {title: presentation.title, pages: available};
                },
              });
            } catch (error) {
              toast(error.message || '课件预览打开失败', 'err');
            } finally {
              if (button.isConnected) button.disabled = false;
            }
          };
        });
        root.querySelectorAll('[data-pdf], [data-zip]').forEach(button => {
          button.onclick = () => {
            const presentation = presentations[Number(button.dataset.pdf ?? button.dataset.zip)];
            const format = 'pdf' in button.dataset ? 'pdf' : 'zip';
            runner.runExport({
              title: presentation.title,
              key: `${course.id}:${lesson.id}:${presentation.id}`,
              format,
              fetchPages: service => service.pages(course, lesson, presentation),
              back: () => showPresentations(true),
              backLabel: '返回课件',
            });
          };
        });
      }, null, '返回', isBack);
    }, () => showPresentations(false));
  }

  showPresentations(false);
}

/** Open bottom sheet for a self-study courseware (type=2): HD preview, PDF/ZIP export, or open official site. */
export function openCardCoursewareSheet(course, card, syncedItem = null) {
  const runner = createSessionRunner();
  const timeZone = sdk.state.context?.timeZone || 'Asia/Shanghai';
  const item = syncedItem || {
    id: `courseware:${course.id}:${card.id}`,
    type: 'homework',
    category: '课件',
    title: card.title,
    course: course.name,
  };

  function showCard(isBack = false) {
    const supported = sdk.capabilities?.slideExport;
    const meta = [course.name, card.time ? friendlyTime(card.time, timeZone, Date.now()) : ''].filter(Boolean).join(' ');
    const summary = syncedItem?.summary ? `<div class="body">${esc(syncedItem.summary)}</div>` : '';
    const note = supported ? '' : '<p class="banner info">更新课简后可导出 PDF 和图片 ZIP；当前仍可直接预览。</p>';
    const body = `
      <div class="detail-head">
        <span class="type-tile">${icon('book')}</span>
        <div class="row-copy">
          <h2 class="detail-title">${esc(card.title)}</h2>
          ${meta ? `<div class="muted">${esc(meta)}</div>` : ''}
        </div>
      </div>
      <div class="detail-tags"><span class="pill done">自学课件</span></div>
      ${summary}
      ${note}
      <p class="footnote">${esc(COURSEWARE_PROGRESS_HINT)}</p>
      <div class="courseware-sheet-actions">
        <button class="primary wide" id="card-preview">${icon('eye')}预览课件</button>
        <div class="att-actions">
          <button class="secondary small" id="card-pdf" ${supported ? '' : 'disabled'}>${icon('download')}导出 PDF</button>
          <button class="secondary small" id="card-zip" ${supported ? '' : 'disabled'}>${icon('download')}图片 ZIP</button>
        </div>
        <button class="secondary wide" id="card-official">${icon('external')}前往雨课堂</button>
      </div>`;
    runner.show('自学课件', body, root => {
      const preview = root.querySelector('#card-preview');
      preview.onclick = async () => {
        preview.disabled = true;
        try {
          const {openCoursewareReader} = await import('./courseware-reader.js');
          if (!runner.isDisposed()) openCoursewareReader(item);
        } catch (error) {
          toast(error.message || '课件预览打开失败', 'err');
        } finally {
          if (preview.isConnected) preview.disabled = false;
        }
      };
      const official = root.querySelector('#card-official');
      official.onclick = async () => {
        official.disabled = true;
        try {
          await sdk.request('ui.openExternal', {url: coursewareOfficialUrl(item, runner.startData.settings?.site)});
        } catch (error) {
          toast(error.message || '雨课堂打开失败，请重试', 'err');
        } finally {
          if (official.isConnected) official.disabled = false;
        }
      };
      for (const [id, format] of [['card-pdf', 'pdf'], ['card-zip', 'zip']]) {
        const btn = root.querySelector(`#${id}`);
        if (btn) btn.onclick = () => runner.runExport({
          title: card.title,
          key: `${course.id}:cards:${card.id}`,
          format,
          fetchPages: service => service.cardPages(course, card),
          back: () => showCard(true),
          backLabel: '返回课件详情',
        });
      }
    }, null, '返回', isBack);
  }

  showCard(false);
}

/** Legacy sheet-based course browser retained for backward compatibility. */
export function openLessonSlides() {
  const runner = createSessionRunner();
  let course, lessonRows = [], lessonPage = 0, moreLessons = false;
  const row = (index, label, description) => `<button class="nav-row" data-choice="${index}">${icon('file')}<span class="row-copy"><span>${esc(label)}</span>${description ? `<small>${esc(description)}</small>` : ''}</span>${icon('next')}</button>`;

  function showCourses() {
    runner.load('课后课件', service => service.courses(), courses => {
      runner.show('课后课件', courses.length ? `<div class="group">${courses.map((item, i) => row(i, item.name, item.className === item.name ? '' : item.className)).join('')}</div>`
        : '<p class="muted">没有可查看的课程</p>', root => {
        root.querySelectorAll('[data-choice]').forEach(button => {
          button.onclick = () => {
            course = courses[Number(button.dataset.choice)];
            lessonRows = []; lessonPage = 0; moreLessons = false;
            fetchLessons();
          };
        });
      });
    }, showCourses);
  }

  function fetchLessons(existing = null) {
    runner.load(course.name, service => service.lessons(course, lessonPage), result => {
      lessonRows = [...new Map([...lessonRows, ...result.items].map(item => [`${item.kind}:${item.id}`, item])).values()];
      lessonPage++;
      moreLessons = result.more;
      showLessons();
    }, fetchLessons, showCourses, '返回课程', existing);
  }

  function showLessons() {
    runner.abort();
    const timeZone = sdk.state.context?.timeZone || 'Asia/Shanghai';
    runner.show(course.name, (lessonRows.length ? `<div class="group">${lessonRows.map((item, i) => row(i, item.title,
      item.time ? friendlyTime(item.time, timeZone, Date.now()) : '')).join('')}</div>` : '<p class="muted">暂未找到课件</p>') +
      (moreLessons ? '<button class="secondary wide" id="slides-more">继续加载</button>' : ''), root => {
      root.querySelectorAll('[data-choice]').forEach(button => {
        button.onclick = () => {
          const picked = lessonRows[Number(button.dataset.choice)];
          if (picked.kind === 'cards') openCardCoursewareSheet(course, picked);
          else openLessonSheet(course, picked);
        };
      });
      const more = root.querySelector('#slides-more');
      if (more) more.onclick = () => { more.disabled = true; more.textContent = '正在读取…'; fetchLessons(more); };
    }, showCourses, '返回课程');
  }

  showCourses();
}
