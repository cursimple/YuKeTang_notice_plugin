import test from 'node:test';
import assert from 'node:assert/strict';
import {lessonSlidesApi} from '../plugin-packages/yuketang-notice/ui/lesson-slides-api.js';

const site = 'changjiang.yuketang.cn';
const cover = 'https://changjiang-private-qn.yuketang.cn/slide/sample.jpg?e=1&token=example';

test('课后课件保留课堂雪花 ID，查询多个课件并按页码排序', async () => {
  const requests = [];
  const responseData = [
    '{"data":{"list":[{"classroom_id":101,"course":{"name":"高等数学","university_id":2797}}]}}',
    '{"data":{"activities":[{"type":14,"courseware_id":924887654321234567,"title":"绪论"},{"type":2,"courseware_id":9}]}}',
    '{"code":0,"data":{"presentationIds":["first","second"],"lessonName":"绪论"}}',
    JSON.stringify({data: [{index: '2', coverUrl: cover}, {index: '1', cover: cover + '1'}]}),
  ];
  const service = lessonSlidesApi({site, csrf: () => 'fixture', fetcher: async (url, init) => {
    requests.push({url: new URL(url), init});
    return new Response(responseData.shift());
  }});
  const [course] = await service.courses();
  const {lessons, more} = await service.lessons(course);
  assert.equal(more, false);
  assert.deepEqual(lessons.map(item => item.id), ['924887654321234567']);
  const presentations = await service.presentations(course, lessons[0]);
  assert.deepEqual(presentations.map(item => item.title), ['绪论 · 课件 1', '绪论 · 课件 2']);
  const pages = await service.pages(course, lessons[0], presentations[1]);
  assert.deepEqual(pages, [{number: 1, url: cover + '1'}, {number: 2, url: cover}]);
  assert.equal(requests[3].url.searchParams.get('lesson_id'), '924887654321234567');
  assert.equal(requests[3].url.searchParams.get('presentationId'), 'second');
  assert.equal(requests[3].init.headers['university-id'], '2797');
  assert.equal(requests[3].init.headers['X-CSRFToken'], 'fixture');
});

test('区分平台拒绝访问、登录过期和未下课', async () => {
  const course = {id: '101', universityId: 2797};
  const lesson = {id: '99', title: '课'};
  for (const [response, error] of [
    [new Response('', {status: 403}), /访问权限/],
    [new Response('{"code":"50000"}'), /重新登录/],
    [new Response('{"code":50030}'), /还在进行/],
  ]) {
    const service = lessonSlidesApi({site, csrf: () => '', fetcher: async () => response});
    await assert.rejects(service.presentations(course, lesson), error);
  }
});
