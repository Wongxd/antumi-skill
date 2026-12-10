'use strict';

const isObject=value=>value!==null && typeof value==='object' && !Array.isArray(value);

function optionalType(object, key, type, path) {
  if (object[key]!=null && typeof object[key]!==type) throw Error(path+'.'+key+' 类型错误');
}

function optionalNumber(object, key, path, {integer=false,positive=false,max=Infinity}={}) {
  const value=object[key];
  if(value==null)return;
  if(!Number.isFinite(value) || value<0 || (positive && value===0) || value>max || (integer && !Number.isSafeInteger(value))) {
    throw Error(path+'.'+key+' 数值不符合公共配置约定');
  }
}

/** 全局与组级配置共用的开关、上限和扩展结构。扩展里的键和值由所属包决定。 */
function checkScope(scope,path) {
  if(!isObject(scope))throw Error(path+' 应为对象');
  optionalType(scope,'enable_bidding','boolean',path);
  optionalNumber(scope,'daily_display_limit',path,{integer:true});
  if(scope.extras!=null){
    if(!isObject(scope.extras))throw Error(path+'.extras 应按包名保存对象');
    for(const [pkg,fields] of Object.entries(scope.extras)) {
      if(fields!=null && !isObject(fields))throw Error(path+'.extras.'+pkg+' 应为对象');
    }
  }
}

/** 即使目标包只透传 JSON，服务端也应保证这些广告资源能在公共表单里原样编辑。 */
function checkResources(items,path,waterfall) {
  if(!Array.isArray(items))throw Error(path+' 应为广告资源数组');
  for(const [i,ad] of items.entries()){
    const itemPath=path+'['+i+']';
    if(!isObject(ad) || !['admob','topon'].includes(ad.platform))throw Error(itemPath+'.platform 平台无效');
    if(!['splash','interstitial','reward','full_native'].includes(ad.format))throw Error(itemPath+'.format 广告类型无效');
    if(typeof ad.ad_id!=='string' || !ad.ad_id.trim())throw Error(itemPath+'.ad_id 广告 ID 为空或类型错误');
    if(!waterfall && ad.level!=null)throw Error(itemPath+'.level 竞价资源不能指定档价');
    optionalNumber(ad,'level',itemPath);
    optionalNumber(ad,'test_price',itemPath);
  }
}

/** 检查公共表单支持的字段和场景引用；仅暂存草稿时可保留已绑定但资源尚未补齐的组。 */
function checkCommon(config, {draft = false} = {}) {
  if (!isObject(config) || !Array.isArray(config.ad_groups) || !Array.isArray(config.scene_bindings)) throw Error('公共配置需要全局配置、广告组和场景列表');
  optionalType(config,'ab_name','string','$');
  const global=config.global_config;
  checkScope(global,'global_config');
  for(const key of ['display_gap_seconds','reading_trigger_seconds'])optionalNumber(global,key,'global_config');
  optionalNumber(global,'ad_load_timeout_seconds','global_config',{positive:true});
  optionalNumber(global,'bidding_downgrade_count','global_config',{integer:true});
  for(const key of ['topon_application_id','topon_application_key'])optionalType(global,key,'string','global_config');
  const groups = new Map();
  for (const [i,group] of config.ad_groups.entries()) {
    const key = group?.group_name;
    const path='ad_groups['+i+']';
    if (typeof key !== 'string' || !key.trim() || groups.has(key)) throw Error(path+'.group_name 为空或重复');
    const scope=group.group_config??{}, scopePath=path+'.group_config';
    checkScope(scope,scopePath);
    for(const field of ['biddingAdsLevelIndex','daily_reward_limit'])optionalNumber(scope,field,scopePath,{integer:true});
    optionalNumber(scope,'native_count_down',scopePath);
    optionalNumber(scope,'native_close_p',scopePath,{integer:true,max:100});
    optionalType(scope,'native_random_close','boolean',scopePath);
    if(scope.native_ctr_type!=null && !['5','7.5','10',5,7.5,10].includes(scope.native_ctr_type))throw Error(scopePath+'.native_ctr_type 样式无效');
    checkResources(group.waterfall,path+'.waterfall',true);
    checkResources(group.bidding??[],path+'.bidding',false);
    groups.set(key,group);
  }
  const bindings=new Map();
  for (const scene of config.scene_bindings) {
    if (!['cold_start','warm_start','install_cold_start','enter_readingpage','change_chapter','reading','exit_readingpage','exit_search'].includes(scene?.scene_name) || bindings.has(scene.scene_name) || !Array.isArray(scene.group_order)) throw Error('场景名称或绑定列表无效，或同一场景出现多次');
    bindings.set(scene.scene_name,scene.group_order);
    if (new Set(scene.group_order).size !== scene.group_order.length) throw Error(scene.scene_name+' 重复绑定了同组');
    for (const key of scene.group_order) {
      const group=groups.get(key);
      if (!group) throw Error(scene.scene_name+' 引用了不存在的广告组 '+key);
      if (!draft && !group.waterfall.length && !((group.group_config?.enable_bidding ?? global.enable_bidding ?? true) && group.bidding?.length)) throw Error(scene.scene_name+' 绑定的 '+key+' 没有可用广告，请调整广告组或解绑');
    }
  }
  // H5 用同一行编辑两种冷启。拒绝无法合并的组顺序，避免保存成功后再也打不开。
  if(bindings.has('install_cold_start') && JSON.stringify(bindings.get('install_cold_start'))!==JSON.stringify(bindings.get('cold_start')??[])) {
    throw Error('install_cold_start.group_order 与 cold_start 不一致，无法合并');
  }
}
module.exports = {checkCommon};
