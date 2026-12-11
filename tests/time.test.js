import test from 'node:test';
import assert from 'node:assert/strict';
import { relativeDeadline, relativeParts, parseQuick, fromWall, localInputs, countdown, nextDeadline, HOUR, MINUTE, DAY, fullDate } from '../public/lib/time.js';
import { task } from './helpers.js';
const zone = 'Asia/Shanghai', now = Date.UTC(2026,11,10,10,0,12,345);
test('252小时34分钟及无范围限制的小时、分钟', () => {
  for (const input of ['252小时34分钟','252h34m']) assert.deepEqual(parseQuick(input),{days:0,hours:252,minutes:34});
  assert.equal(relativeDeadline(0,252,34,now),now+252*HOUR+34*MINUTE);
  assert.equal(relativeDeadline(0,0,90,now),now+90*MINUTE);
  assert.equal(relativeDeadline(2,135,120,now),now+2*DAY+137*HOUR);
  assert.deepEqual(relativeParts(now+252*HOUR+34*MINUTE,now),{days:10,hours:12,minutes:34,overdue:false});
});
test('快捷文本、中文、空白及模糊表达', () => {
  assert.deepEqual(parseQuick('2天5小时30分钟'),{days:2,hours:5,minutes:30});
  assert.deepEqual(parseQuick(' 2D 3H '),{days:2,hours:3,minutes:0});
  assert.deepEqual(parseQuick('90分钟'),{days:0,hours:0,minutes:90});
  for (const [input,days] of [['明天',1],['后天',2],['一周后',7]]) assert.deepEqual(parseQuick(input),{calendarDays:days,needsTime:true});
  for (const input of ['晚上','明天下午','1h2h','1.5h','-2h','2小时垃圾','']) assert.throws(()=>parseQuick(input));
  for (const args of [[0,-1,0],[0,1.5,0],[Infinity,0,0],[0,1e18,0]]) assert.throws(()=>relativeDeadline(...args));
});
test('跨日、跨月、跨年、闰年与非闰年', () => {
  for (const [date,time,duration,expected] of [
    ['2026-12-31','23:00',2*HOUR,'2027-01-01'],
    ['2026-04-30','23:30',HOUR,'2026-05-01'],
    ['2028-02-28','23:30',DAY,'2028-02-29'],
    ['2027-02-28','23:30',DAY,'2027-03-01']
  ]) assert.equal(localInputs(fromWall(date,time,zone)+duration,zone).date,expected);
  assert.throws(()=>fromWall('2027-02-29','12:00',zone));
});
test('绝对时间双向换算保持毫秒，未改动时间不重新基于现在计算', () => {
  const deadline = relativeDeadline(0,252,34,now);
  const parts = relativeParts(deadline,now);
  assert.equal(relativeDeadline(parts.days,parts.hours,parts.minutes,now),deadline);
  assert.equal(deadline % 1000,345);
  assert.equal(fromWall('2026-12-13','18:30',zone),Date.UTC(2026,11,13,10,30));
  assert.match(fullDate(fromWall('2026-12-13','18:30',zone),zone),/星期日/);
});
test('夏令时不存在和重复时刻必须明确处理', () => {
  assert.throws(()=>fromWall('2026-03-08','02:30','America/New_York'),/跳过/);
  assert.throws(()=>fromWall('2026-11-01','01:30','America/New_York'),/两次/);
  assert.equal(fromWall('2026-11-01','01:30','America/New_York','later')-fromWall('2026-11-01','01:30','America/New_York','earlier'),HOUR);
});
test('五种实时倒计时格式、秒数、超时、无截止时间', () => {
  const end = now+252*HOUR+34*MINUTE+56*1000;
  assert.equal(countdown(end,now,'hm'),'252小时34分钟');
  assert.equal(countdown(end,now,'dhm'),'10天12小时34分钟');
  assert.equal(countdown(end,now,'m'),'15154分钟');
  assert.equal(countdown(end,now,'dhms'),'10天12小时34分钟56秒');
  assert.equal(countdown(end,now,'hms'),'252小时34分钟56秒');
  assert.equal(countdown(now-90*MINUTE,now),'已超时 1小时30分钟');
  assert.equal(countdown(null,now),'普通待办');
});
test('每日、每周、每月、自定义间隔；月末锚点和错过周期', () => {
  const start = fromWall('2028-01-31','18:30',zone);
  const monthly = task({deadline:start,repeat:{unit:'month',interval:1,zone,anchorDay:31}});
  const feb = nextDeadline(monthly,start);
  assert.equal(localInputs(feb,zone).date,'2028-02-29');
  assert.equal(localInputs(nextDeadline({...monthly,deadline:feb},feb),zone).date,'2028-03-31');
  for (const [unit,interval,amount] of [['day',1,DAY],['week',2,14*DAY],['hour',3,3*HOUR],['minute',90,90*MINUTE]]) {
    const t = task({deadline:start,repeat:{unit,interval,zone,anchorDay:31}});
    assert.equal(nextDeadline(t,start),start+amount);
    assert.ok(nextDeadline(t,start+200*DAY)>start+200*DAY);
  }
});
test('日历重复保持夏令时时区墙钟时间', () => {
  const t = task({deadline:fromWall('2026-03-07','18:30','America/New_York'),repeat:{unit:'day',interval:1,zone:'America/New_York',anchorDay:7}});
  assert.equal(nextDeadline(t,t.deadline)-t.deadline,23*HOUR);
  assert.equal(localInputs(nextDeadline(t,t.deadline),'America/New_York').time,'18:30');
});
