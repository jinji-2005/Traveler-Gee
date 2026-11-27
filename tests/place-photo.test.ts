import assert from "node:assert/strict";
import { test } from "node:test";
import type { PoiSummary } from "../src/amap/types.js";
import { isAmapPhotoUrl, pickPlacePhotos } from "../src/server/place-photo.js";

const TARGET = { lng: 121.49, lat: 31.239 };
const COVER = "https://store.is.autonavi.com/showpic/cover";
const COVER2 = "https://store.is.autonavi.com/showpic/cover2";
const COVER3 = "https://store.is.autonavi.com/showpic/cover3";
const COMMENT = "https://aos-comment.amap.com/showpic/comment";

function poi(
  name: string,
  lng: number,
  lat: number,
  photos?: string[],
  address?: string,
): PoiSummary {
  const photoUrls = photos ? [...photos] : undefined;
  return {
    id: name,
    name,
    location: { lng, lat },
    ...(photoUrls ? { photoUrl: photoUrls[0], photoUrls } : {}),
    ...(address ? { address } : {}),
  };
}

test("isAmapPhotoUrl 只接受高德图片域名", () => {
  assert.equal(isAmapPhotoUrl(COVER), true);
  assert.equal(isAmapPhotoUrl(COMMENT), true);
  assert.equal(isAmapPhotoUrl("https://evil.example.com/x.jpg"), false);
  assert.equal(isAmapPhotoUrl("javascript:alert(1)"), false);
  assert.equal(isAmapPhotoUrl(undefined), false);
});

test("pickPlacePhotos 选最匹配的 POI 并返回它的多张图", () => {
  const far = poi("外滩（远）", 121.5, 31.239, [COVER]);
  const near = poi("外滩", 121.4903, 31.2391, [COVER, COVER2, COVER3], "中山东一路");
  const noPhoto = poi("外滩观景台", 121.4901, 31.2392);

  const place = pickPlacePhotos([far, noPhoto, near], TARGET);
  assert.ok(place);
  assert.equal(place.name, "外滩");
  assert.equal(place.address, "中山东一路");
  assert.deepEqual(place.photos, [COVER, COVER2, COVER3]);
  assert.ok(place.distanceMeters >= 0);
});

test("pickPlacePhotos 主 POI 图不足 3 张时从同名 POI 补图", () => {
  const primary = poi("外滩", 121.4903, 31.2391, [COVER]);
  const related = poi("外滩-观景大道", 121.4905, 31.2392, [COVER2, COVER3]);

  const place = pickPlacePhotos([primary, related], TARGET, { preferredName: "外滩" });
  assert.deepEqual(place?.photos, [COVER, COVER2, COVER3]);
});

test("pickPlacePhotos 去重并最多返回 8 张", () => {
  const many = Array.from({ length: 12 }, (_, index) => `https://store.is.autonavi.com/p${index}`);
  const place = pickPlacePhotos([poi("外滩", 121.49, 31.239, [COVER, COVER, ...many])], TARGET);
  assert.equal(place?.photos.length, 8);
  assert.equal(new Set(place?.photos).size, 8);
});

test("pickPlacePhotos 跳过外链、无图、过远和出入口 POI", () => {
  const evil = poi("假图片", 121.4902, 31.2391, ["https://evil.example.com/x.jpg"]);
  const tooFar = poi("异地同名", 121.8, 31.6, [COVER]);
  const noPhoto = poi("无图", 121.4901, 31.2391);
  const exit = poi("人民广场地铁站20号口", 121.4901, 31.2391, [COVER2]);
  const plaza = poi("上海人民广场", 121.4902, 31.2392, [COVER]);

  assert.deepEqual(pickPlacePhotos([evil, tooFar, noPhoto], TARGET), undefined);
  assert.equal(
    pickPlacePhotos([exit, plaza], TARGET, { preferredName: "人民广场" })?.name,
    "上海人民广场",
  );
});

test("pickPlacePhotos 传入 preferredName 时同名 POI 优先", () => {
  const contains = poi("外滩观景台", 121.4901, 31.2391, [COVER2]);
  const exact = poi("外滩", 121.492, 31.2405, [COVER]);

  const place = pickPlacePhotos([contains, exact], TARGET, { preferredName: "外滩" });
  assert.equal(place?.name, "外滩");
  // 主 POI 只有一张封面，会从同名候选补到至少 3 张
  assert.equal(place?.photos[0], COVER);
  assert.ok((place?.photos.length ?? 0) >= 2);
});

test("pickPlacePhotos 支持覆盖最大距离", () => {
  const far = poi("外滩", 121.5, 31.239, [COVER]);
  assert.equal(pickPlacePhotos([far], { lng: 121.49, lat: 31.239 }, { maxDistanceMeters: 10 }), undefined);
});

test("pickPlacePhotos 把封面图排在评论图前面", () => {
  const place = pickPlacePhotos([poi("外滩", 121.49, 31.239, [COMMENT, COVER])], TARGET);
  assert.deepEqual(place?.photos, [COVER, COMMENT]);
});

test("pickPlacePhotos 没有候选时返回 undefined", () => {
  assert.equal(pickPlacePhotos([], TARGET), undefined);
});
