import {originalSlideImageUrl} from './courseware-layout.js';
import {normalizeAvatarUrl} from '../main.js';

const sites = new Set(['changjiang.yuketang.cn', 'www.yuketang.cn', 'huanghe.yuketang.cn', 'pro.yuketang.cn']);
const numericId = value => typeof value === 'string' && /^[1-9]\d{0,29}$/.test(value)
  ? value : Number.isSafeInteger(value) && value > 0 ? String(value) : '';
const presentationId = value => typeof value === 'string' && /^[\w-]{1,96}$/.test(value) ? value : numericId(value);

const isAuthError = error => Boolean(error?.authExpired);

function createError(message, extra = {}) {
  return Object.assign(new Error(message), extra);
}

function parseTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const raw = value.trim();
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? (n < 1e12 ? n * 1000 : n) : 0;
    }
    const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}+08:00`;
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

/** Format YuKeTang 6-digit term code: 202501 -> 2025秋, 202502 -> 2026春. */
export function formatTerm(term) {
  if (term == null || term === '' || term === 0) return '';
  const text = String(term).trim();
  if (!/^\d{6}$/.test(text)) return text;
  const year = Number(text.slice(0, 4));
  const half = text.slice(4);
  if (half === '02') return `${year + 1}春`;
  if (half === '01') return `${year}秋`;
  return text;
}

export function sortCourses(courses) {
  const list = [...courses];
  const maxTerm = list.reduce((max, item) => (!item.archived && Number(item.term) > max ? Number(item.term) : max), 0);
  return list.map(item => ({
    ...item,
    isCurrentTerm: !item.archived && maxTerm > 0 && Number(item.term) === maxTerm,
  })).sort((a, b) => {
    const archDiff = Number(Boolean(a.archived)) - Number(Boolean(b.archived));
    if (archDiff) return archDiff;
    const termGroupDiff = Number(b.isCurrentTerm) - Number(a.isCurrentTerm);
    if (termGroupDiff) return termGroupDiff;
    const topDiff = (Number(b.topTime) || 0) - (Number(a.topTime) || 0);
    if (topDiff) return topDiff;
    const termDiff = (Number(b.term) || 0) - (Number(a.term) || 0);
    if (termDiff) return termDiff;
    const timeDiff = (Number(b.createTime) || 0) - (Number(a.createTime) || 0);
    if (timeDiff) return timeDiff;
    return String(a.name || a.className || '').localeCompare(String(b.name || b.className || ''), 'zh-CN');
  });
}

export function filterCourses(courses, {query = '', scope = 'all'} = {}) {
  const needle = String(query || '').trim().toLowerCase();
  return courses.filter(course => {
    const scopeMatch = scope === 'all'
      || (scope === 'archived' ? Boolean(course.archived) : !course.archived);
    if (!scopeMatch) return false;
    if (!needle) return true;
    return [course.name, course.className, course.teacher, formatTerm(course.term)]
      .some(field => String(field || '').toLowerCase().includes(needle));
  });
}

/** Stable 0..7 gradient palette index matching YangtzeYuKeTang_Tools courseBrush. */
export function courseColorIndex(courseId) {
  const text = String(courseId || '');
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash * 31) + text.charCodeAt(i)) | 0;
  }
  return ((hash % 8) + 8) % 8;
}

function safeHttpsUrl(raw, base) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return '';
  try {
    const normalized = originalSlideImageUrl(trimmed, base) || trimmed;
    const parsed = new URL(normalized, base);
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.hash) return parsed.href;
  } catch { /* An unpublished or invalid page cannot be exported. */ }
  return '';
}

export function lessonSlidesApi({site, fetcher, csrf, signal}) {
  const host = sites.has(site) ? site : 'changjiang.yuketang.cn';
  const base = `https://${host}`;

  async function read(path, classroom) {
    const headers = {Accept: 'application/json'};
    if (classroom) {
      const university = String(classroom.universityId || 0);
      Object.assign(headers, {
        xtbz: 'ykt', 'Xt-Agent': 'web', 'X-Client': 'web',
        'uv-id': university, 'university-id': university,
        'classroom-id': classroom.id, 'X-CSRFToken': await csrf(),
      });
    }
    const response = await fetcher(base + path, {credentials: 'include', headers, signal});
    if (response.status === 401) throw createError('登录已失效，请重新登录雨课堂', {authExpired: true});
    if (response.status === 403) throw createError('雨课堂未开放这份资料的访问权限');
    if (!response.ok) throw createError(`雨课堂请求失败（HTTP ${response.status}）`);
    const text = await response.text();
    let json;
    try {
      // Classroom and lesson IDs can be 64-bit snowflakes. Retain their exact decimal digits.
      json = JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, token =>
        /^\d{16,}$/.test(token) && !Number.isSafeInteger(Number(token)) ? `"${token}"` : token));
    } catch { throw createError('雨课堂返回的资料格式异常，请重试'); }
    if (String(json?.code) === '50000' || json?.msg === 'UNAUTHENTICATED') {
      throw createError('登录已失效，请重新登录雨课堂', {authExpired: true});
    }
    if (String(json?.code) === '50030' || json?.msg === 'LESSON_ON') {
      throw createError('课堂还在进行，请下课后再查看课件', {lessonOngoing: true});
    }
    if (json?.success === false || [json?.code, json?.errcode].some(code => code != null && String(code) !== '0')) {
      throw createError('雨课堂暂未开放这份资料，请稍后重试');
    }
    if (!json?.data || typeof json.data !== 'object') throw createError('雨课堂返回的资料格式异常，请重试');
    return json.data;
  }

  function mapCourse(row, fallbackUniversityId, archived) {
    const id = (archived && numericId(row?.id)) || numericId(row?.classroom_id);
    if (!id) return null;
    const name = String(row.course?.name || row.course_name || row.name || '未命名课程').trim();
    const className = String(row.name || row.classroom_name || '').trim();
    const rawStudents = Number(row.students_count ?? row.student_count);
    return {
      id,
      name,
      className,
      teacher: String(row.teacher?.name || '').trim(),
      teacherAvatar: normalizeAvatarUrl(row.teacher?.avatar || row.teacher?.picture),
      universityLogo: normalizeAvatarUrl(row.course?.university_mini_logo || row.university_mini_logo),
      term: Number(row.term) || 0,
      archived,
      topTime: archived ? 0 : Number(row.top_time) || 0,
      createTime: parseTimestamp(row.create_time),
      studentsCount: Number.isFinite(rawStudents) && rawStudents > 0 ? rawStudents : null,
      universityId: Number(row.course?.university_id || row.university_id || fallbackUniversityId) || 0,
    };
  }

  async function fetchActiveCourses() {
    let failure;
    try {
      const data = await read('/v2/api/web/courses/list?identity=2');
      if (Array.isArray(data.list) && data.list.length) return data.list;
      if (!Array.isArray(data.list)) throw createError('课程列表读取失败，请重试');
    } catch (error) {
      if (isAuthError(error) || signal?.aborted) throw error;
      failure = error;
    }
    try {
      const fallback = await read('/v/course_meta/learning_list/');
      if (Array.isArray(fallback)) return fallback;
      if (Array.isArray(fallback.list)) return fallback.list;
    } catch (error) {
      if (isAuthError(error) || signal?.aborted) throw error;
    }
    if (failure) throw failure;
    return [];
  }

  async function fetchArchivedCourses() {
    try {
      const data = await read('/v/course_meta/my_archive_courses');
      return Array.isArray(data.classrooms) ? data.classrooms : [];
    } catch (error) {
      if (signal?.aborted) throw error;
      return [];
    }
  }

  return {
    async courses() {
      const [activeRaw, archivedRaw] = await Promise.all([
        fetchActiveCourses(),
        fetchArchivedCourses(),
      ]);
      const schoolRow = [...activeRaw, ...archivedRaw].find(row => row?.course?.university_id || row?.university_id);
      const fallbackUniversityId = Number(schoolRow?.course?.university_id || schoolRow?.university_id || 0) || 0;
      const byId = new Map();
      for (const [rows, archived] of [[activeRaw, false], [archivedRaw, true]]) {
        for (const row of rows) {
          const course = mapCourse(row, fallbackUniversityId, archived);
          if (course && !byId.has(course.id)) byId.set(course.id, course);
        }
      }
      return sortCourses([...byId.values()]);
    },

    async lessons(course, page = 0) {
      const id = numericId(course.id);
      if (!id) throw createError('课程编号无效');
      const size = 50;
      const data = await read(`/v2/api/web/logs/learn/${id}?actype=-1&page=${page}&offset=${size}&sort=-1`);
      if (!Array.isArray(data.activities)) throw createError('课堂列表读取失败，请重试');
      const items = [];
      const seen = new Set();
      for (const row of data.activities) {
        const kind = String(row?.type) === '14' ? 'lesson' : String(row?.type) === '2' ? 'cards' : '';
        if (!kind) continue;
        const itemId = numericId(row?.courseware_id) || numericId(row?.id);
        if (!itemId) continue;
        const dedupeKey = `${kind}:${itemId}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        const time = parseTimestamp(row.start || row.create_time);
        items.push({
          id: itemId,
          kind,
          title: String(row.title || (kind === 'cards' ? '自学课件' : '课堂')).trim(),
          time,
          live: kind === 'lesson' && row.is_finished === false,
        });
      }
      const lessons = items.filter(item => item.kind === 'lesson');
      const cards = items.filter(item => item.kind === 'cards');
      return {lessons, cards, items, more: data.activities.length >= size};
    },

    async presentations(course, lesson) {
      const data = await read(`/api/v3/classroom-report/student/lesson-info?lesson_id=${lesson.id}`, course);
      let entries = [];
      let ids = Array.isArray(data.presentationIds) ? data.presentationIds : [];
      if (!ids.length) {
        const review = await read(`/api/v3/classroom-report/student/review?lesson_id=${lesson.id}`, course);
        if (Array.isArray(review.lessonStats?.presentation)) {
          entries = review.lessonStats.presentation;
          ids = entries.map(item => item?.presentationId ?? item?.id);
        }
      }
      const fallbackName = String(data.lessonName || data.title || lesson.title || '课堂课件').trim();
      const metaById = new Map(entries.map(item => [presentationId(item?.presentationId ?? item?.id), item]));
      return [...new Set(ids.map(presentationId).filter(Boolean))].map((id, index, all) => {
        const meta = metaById.get(id);
        const count = Number(meta?.totalCount || meta?.count || 0) || 0;
        const metaTitle = String(meta?.title || '').trim();
        return {
          id,
          title: metaTitle || (all.length > 1 ? `${fallbackName} 课件 ${index + 1}` : fallbackName),
          totalCount: count,
          cover: normalizeAvatarUrl(meta?.cover),
        };
      });
    },

    async pages(course, lesson, presentation) {
      const data = await read(
        `/api/v3/classroom-report/student/ppt?lesson_id=${lesson.id}&presentationId=${encodeURIComponent(presentation.id)}`,
        course,
      );
      const list = Array.isArray(data) ? data : data.slideList;
      if (!Array.isArray(list)) throw createError('课件页面读取失败，请重试');
      return list.map((slide, index) => {
        const cover = slide?.cover || slide?.coverUrl || slide?.thumbnail;
        const url = safeHttpsUrl(cover, base);
        const number = Number(slide?.index);
        return {url, number: Number.isSafeInteger(number) && number > 0 ? number : index + 1};
      }).sort((a, b) => a.number - b.number);
    },

    async cardPages(course, card) {
      const cid = numericId(course.id), cardId = numericId(card.id);
      if (!cid || !cardId) throw createError('课件编号无效');
      const data = await read(`/v2/api/web/cards/detlist/${cardId}?classroom_id=${cid}`, course);
      const list = Array.isArray(data.Slides) ? data.Slides : [];
      if (!list.length) throw createError('这份课件暂时没有页面');
      return list.map((slide, index) => {
        const number = Number(slide?.PageIndex);
        return {
          url: safeHttpsUrl(slide?.Cover, base),
          number: Number.isSafeInteger(number) && number > 0 ? number : index + 1,
        };
      }).sort((a, b) => a.number - b.number);
    },
  };
}
