'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {checkCommon} = require('./check-common.cjs');

/** 复用工作台的脚本约束。每次验收在新的 JS 上下文装载本包脚本，模拟服务端不共享调用状态。 */
function loadAdapter(filename) {
  assert.match(filename, /\.c?js$/i, '上传文件需要 .js 或 .cjs 扩展名');
  const source = fs.readFileSync(filename);
  assert.ok(source.length > 0 && source.length <= 256 * 1024, '脚本需要为 256 KiB 以内的 UTF-8 文件');
  const text = new TextDecoder('utf-8', {fatal:true}).decode(source);
  const load = new vm.Script('(function(module, exports){\n'+text+'\n}).call(module.exports,module,exports);',
    {filename:path.basename(filename)});
  const decode = new vm.Script('JSON.parse(inputJSON)');
  const call = new vm.Script('module.exports[direction](input)');
  const timeout = {timeout:3000};
  return (direction, input, expectedError) => {
    const mod = {exports:{}};
    const context = vm.createContext({module:mod, exports:mod.exports, direction, inputJSON:JSON.stringify(input)});
    load.runInContext(context, timeout);
    for (const key of ['toApp','fromApp']) {
      const fn = mod.exports?.[key];
      assert.ok(typeof fn === 'function' && Object.prototype.toString.call(fn) === '[object Function]',
        '脚本需要导出同步函数 '+key);
    }
    // JSON 和脚本使用同一 realm；即使目标脚本按 instanceof 判断数组也与实际调用一致。
    const value = context.input = decode.runInContext(context, timeout);
    let result;
    try {
      if (expectedError !== undefined) {
        assert.throws(() => call.runInContext(context, timeout),
          err => String(err?.message ?? err).includes(expectedError), '预期脚本报错并包含 '+expectedError);
        return;
      }
      result = call.runInContext(context, timeout);
    } finally {
      assert.deepEqual(structuredClone(value), input, '转换修改了输入');
    }
    assert.ok(result && typeof result === 'object' && !Array.isArray(result) && typeof result.then !== 'function',
      '转换函数应同步返回 JSON 对象');
    const output = JSON.parse(JSON.stringify(result));
    assert.ok(output && typeof output === 'object' && !Array.isArray(output), '序列化后的根节点需要为 JSON 对象');
    return output;
  };
}

/** 独立验证两个方向的预期，并把真正的返回值交给另一方向。反向产生的公共稿必须可被 Spark 接受。 */
function verify(convert, spec) {
  assert.ok(Array.isArray(spec.pairs) && spec.pairs.length, '请至少提供一对独立编写的预期对象');
  assert.ok(Array.isArray(spec.errors) && spec.errors.length, '请至少提供一个含字段路径的边界错误用例');
  function importApp(input) {
    const common = convert('fromApp', input);
    checkCommon(common);
    assert.equal(common.version, '1.0.0', '反向结果需要给出 Spark 公共协议版本 1.0.0');
    return common;
  }
  for (const pair of spec.pairs) {
    checkCommon(pair.common);
    assert.equal(pair.common.version, '1.0.0', '正向成功用例应使用公共协议版本 1.0.0');
    const expectedCommon = pair.importedCommon ?? pair.common;
    const expectedApp = pair.reexportedApp ?? pair.app;
    const exported = convert('toApp', pair.common);
    const imported = importApp(pair.app);
    assert.deepEqual(exported, pair.app, pair.name+' · 正向结果与独立预期不同');
    assert.deepEqual(imported, expectedCommon, pair.name+' · 反向结果与独立预期不同');
    assert.deepEqual(convert('toApp', pair.common), exported, pair.name+' · 重复导出不一致');
    assert.deepEqual(importApp(pair.app), imported, pair.name+' · 重复导入不一致');
    assert.deepEqual(importApp(exported), expectedCommon, pair.name+' · 公共→目标→公共不一致');
    assert.deepEqual(convert('toApp', imported), expectedApp, pair.name+' · 目标→公共→目标不一致');
    console.log('通过 · '+pair.name);
  }
  for (const item of spec.errors) {
    assert.ok(['toApp','fromApp'].includes(item.direction) && typeof item.includes==='string' && item.includes.length,
      '错误用例须写明转换方向及错误应包含的字段路径');
    convert(item.direction, item.input, item.includes);
    console.log('通过 · '+item.name);
  }
  console.log(spec.pairs.length+' 组双向样例，'+spec.errors.length+' 个错误样例通过');
}

try {
  const [script, cases] = process.argv.slice(2);
  if (!script || !cases) throw Error('用法：node verify.cjs <适配脚本.cjs> <验收用例.json>');
  verify(loadAdapter(path.resolve(script)), JSON.parse(fs.readFileSync(cases,'utf8')));
} catch (err) {
  console.error(err);
  process.exitCode = 1;
}
