import assert from "node:assert/strict";
import { test } from "node:test";
import type { PoiSummary } from "../src/amap/types.js";
import { isAmapPhotoUrl, pickPhotoPoi } from "../src/server/place-photo.js";

const TARGET = { lng: 121.49, lat: 31.239 };
const PHOTO = "https://store.is.autonavi.com/showpic/abc";

function poi(
  name: string,
  lng: number,
  lat: number,
  photoUrl?: string,
  address?: string,
): PoiSummary {
  return {
    id: name,
    name,
    location: { lng, lat },
    ...(photoUrl ? { photoUrl } : {}),
    ...(address ? { address } : {}),
  };
}

test("isAmapPhotoUrl 只接受高德图片域名", () => {
  assert.equal(isAmapPhotoUrl(PHOTO), true);
  assert.equal(isAmapPhotoUrl("http://aos-comment.amap.com/x.jpg"), true);
  assert.equal(isAmapPhotoUrl("https://evil.example.com/x.jpg"), false);
  assert.equal(isAmapPhotoUrl("javascript:alert(1)"), false);
  assert.equal(isAmapPhotoUrl(undefined), false);
});

test("pickPhotoPoi 选有图且离目标点最近的一条", () => {
  const far = poi("外滩（远）", 121.5, 31.239, "https://store.is.autonavi.com/far.jpg");
  const near = poi(
    "外滩",
    121.4903,
    31.2391,
    PHOTO,
    "上海市黄浦区中山东一路",
  );
  const noPhoto = poi("外滩观景台", 121.4901, 31.2392);

  const photo = pickPhotoPoi([far, noPhoto, near], TARGET);
  assert.ok(photo);
  assert.equal(photo.name, "外滩");
  assert.equal(photo.photoUrl, PHOTO);
  assert.equal(photo.address, "上海市黄浦区中山东一路");
  assert.ok(photo.distanceMeters >= 0);
});

test("pickPhotoPoi 跳过外链、无图和超出距离上限的 POI", () => {
  const evil = poi("假图片", 121.4902, 31.2391, "https://evil.example.com/x.jpg");
  const tooFar = poi("异地同名", 121.8, 31.6, PHOTO);
  const noPhoto = poi("无图", 121.4901, 31.2391);

  assert.equal(pickPhotoPoi([evil, tooFar, noPhoto], TARGET), undefined);
});

test("pickPhotoPoi 没有候选时返回 undefined", () => {
  assert.equal(pickPhotoPoi([], TARGET), undefined);
});

test("pickPhotoPoi 传入 preferredName 时同名 POI 优先", () => {
  const contains = poi("外滩观景台", 121.4901, 31.2391, PHOTO);
  const exact = poi("外滩", 121.492, 31.2405, "https://store.is.autonavi.com/exact.jpg");

  const photo = pickPhotoPoi([contains, exact], TARGET, { preferredName: "外滩" });
  assert.equal(photo?.name, "外滩");
  assert.equal(photo?.photoUrl, "https://store.is.autonavi.com/exact.jpg");
});

test("pickPhotoPoi 支持覆盖最大距离", () => {
  const target = { lng: 121.49, lat: 31.239 };
  const far = poi("外滩", 121.5, 31.239, PHOTO);
  assert.equal(pickPhotoPoi([far], target, { maxDistanceMeters: 10 }), undefined);
});

test("pickPhotoPoi 优先高德封面图，而不是评论图", () => {
  const comment = poi("人民广场", 121.4751, 31.2288, "https://aos-comment.amap.com/x.jpg");
  const cover = poi("上海人民广场", 121.4752, 31.2288, PHOTO);
  const photo = pickPhotoPoi([comment, cover], { lng: 121.475, lat: 31.2288 }, {
    preferredName: "人民广场",
  });
  assert.equal(photo?.name, "上海人民广场");
});

test("pickPhotoPoi 不把地铁口/出入口当作地点图片", () => {
  const exit = poi("人民广场地铁站20号口", 121.4751, 31.2288, PHOTO);
  const plaza = poi("上海人民广场", 121.4753, 31.229, PHOTO);
  const photo = pickPhotoPoi([exit, plaza], { lng: 121.475, lat: 31.2288 }, {
    preferredName: "人民广场",
  });
  assert.equal(photo?.name, "上海人民广场");
});
