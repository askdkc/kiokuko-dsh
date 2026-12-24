# 今日のKiokuko DSH｜記憶同士の矛盾を優先してAIに伝える仕組み

2026年12月25日確認・v0.2.98・GitHub main [5cd8156](https://github.com/askdkc/kiokuko-dsh/commit/5cd81567d7ee0a26e12ac911f4d7c559d88c3555)

今回はLSPから少し離れ、Kiokukoの記憶機能を支える **Relation Delivery（記憶間の関係情報の伝達）** を取り上げる。

## 1. なぜ記憶同士の関係が必要なのか

AIが過去の記憶を検索するとき、関連する文章だけを渡すと、古い判断と新しい判断を混同する可能性がある。

例えば、検索システムの開発中に、次の3件の記憶が保存されていたとする。説明用の架空の例だ。

| 記憶 | 内容 |
|---|---|
| A | 全文検索にはElasticsearchを採用する |
| B | 運用コストを抑えるため、Elasticsearchを廃止してSQLite FTS5に移行する |
| C | SQLite FTS5で必要な検索性能を満たすことを確認した |

この場合、記憶BはAと矛盾し、記憶CはBを裏付けている。

```text
記憶C ── supports ──→ 記憶B ── contradicts ──→ 記憶A
```

Kiokukoは、こうした関係を記憶本文と一緒にAIへ渡せる。現在、対応している関係は4種類ある。

| 関係 | 意味 |
|---|---|
| `supports` | 別の記憶を裏付ける |
| `contradicts` | 別の記憶と矛盾する |
| `derived_from` | 別の記憶をもとに作られた |
| `related_to` | 別の記憶と関連している |

いずれも関係の向きを保持する。ただし、`contradicts` が示すのは矛盾の存在までだ。どちらが正しいのか、どちらが現在も有効なのかは、別途判断する必要がある。

## 2. 矛盾を優先するコード

[src/memory/relation-delivery.ts の46行目](https://github.com/askdkc/kiokuko-dsh/blob/5cd81567d7ee0a26e12ac911f4d7c559d88c3555/src/memory/relation-delivery.ts#L46)を、読みやすいように改行して引用する。

```typescript
const prioritized = [...value.edges].sort((a, b) =>
  Number(b.type === 'contradicts') -
  Number(a.type === 'contradicts')
);
```

`value.edges` には、記憶同士の関係が入っている。`Number()` は条件が成立すれば `1`、成立しなければ `0` を返す。この差を使って、`contradicts` を配列の先頭に集める。

| 並べ替え前 | 並べ替え後 |
|---|---|
| supports | **contradicts** |
| related_to | **contradicts** |
| contradicts | supports |
| derived_from | related_to |
| contradicts | derived_from |

この処理が実行されるのは、関係情報が文字数の上限を超えた場合だ。矛盾する関係から順に、残りの文字数に収まるものを採用する。

これにより、過去の判断を裏付ける情報だけが残り、その判断に反する情報が消えてしまう危険を減らせる。ただし、矛盾する関係でも残りの文字数に収まらなければ省略される。

## 3. AIに渡す情報量

[src/memory/context-budget.ts](https://github.com/askdkc/kiokuko-dsh/blob/5cd81567d7ee0a26e12ac911f4d7c559d88c3555/src/memory/context-budget.ts)で、次の既定値を定めている。

| 項目 | 既定値 |
|---|---:|
| 記憶のタイトル・要約・本文の合計 | 16,000文字 |
| 関係情報の文字数上限 | 8,000文字 |
| 関係情報の件数上限 | 128件 |

文字数はUnicodeコードポイント単位で数える。トークン数とは異なる。

記憶本文と関係情報には、それぞれ独立した文字数の上限がある。関係情報の文字数には、JSONの外側の `relationDelivery` キーや括弧、配信状態なども含まれる。

### 件数上限を超えた場合

[SQLiteから関係情報を取得する段階](https://github.com/askdkc/kiokuko-dsh/blob/5cd81567d7ee0a26e12ac911f4d7c559d88c3555/src/memory/relation-delivery.ts#L92-L127)にも、矛盾を優先する仕組みがある。既定の設定では、次のように処理する。

1. 最大129件まで取得し、128件の上限を超えているか確認する。
2. 上限を超えていれば、同じ記憶の集合から `contradicts` だけを最大128件取得する。
3. 取得した矛盾関係に文字数の上限を適用する。
4. 1件以上渡せた場合は `partial` と明示する。

矛盾する関係が見つからなければ、`omitted_edge_cap` となり、関係は1件も渡されない。

この仕組みにより、最初の129件に含まれていなかった矛盾も拾える。

## 4. Kiokuko全体における役割

記憶をAIに渡す流れを簡略化すると、次のようになる。

```text
ユーザーからの新しい依頼
          ↓
関連する記憶を検索・選択
          ↓
    Relation Delivery
    ├─ 記憶間の関係を取得
    ├─ 上限を超えたら矛盾を優先
    └─ 配信状態を明示
          ↓
最終的に採用した記憶に合わせて関係を絞り込む
          ↓
記憶本文と関係情報をAIに渡す
```

Relation Delivery自体に追加のLLM呼び出しは必要ない。保存済みの関係をSQLiteとTypeScriptで処理する。

ここで重要なのは、**すでに選ばれた記憶同士の関係が処理対象になる**ことだ。

冒頭の例で、検索段階で記憶Bが選ばれなければ、Relation DeliveryだけではAとBの矛盾を伝えられない。また、記憶本文を解析して新たな矛盾を自動判定する機能もない。

## 5. 今日の次の一手

AIが廃止済みの設計を繰り返し提案したら、AgenticReplayでモデル入力を確認してみる。

同じDSHセッションとワークスペースに完了済みの記録があれば、次のコマンドで参照できる。

```text
/kioku-agenticreplay list
/kioku-agenticreplay export run_<id>
```

`run_<id>` は、`list` に表示された実際の記録IDに置き換える。

出力されたHTMLで `model.request` の本文を開き、`Stored relation data` や `relationDelivery` を探す。関係情報には、次の6種類の配信状態がある。

| status | 意味 |
|---|---|
| `complete` | 渡された記憶同士の保存済み関係をすべて網羅した |
| `partial` | 一部の関係だけを渡した |
| `omitted_edge_cap` | 件数上限により関係をすべて省略した |
| `omitted_budget` | 文字数上限などにより、渡せる関係が残らなかった |
| `omitted_unknown_type` | 未対応の関係種別が含まれていたため省略した |
| `omitted_legacy` | 過去の記録などから関係情報を復元できなかった |

さらに、`selectionOmissions` を確認すると、記憶の選択段階に関する情報も得られる。

| 値 | 意味 |
|---|---|
| `body_budget` | 記憶本文の文字数制限 |
| `item_limit` | 記憶の件数制限 |
| `final_filter` | 最終的な絞り込み |

**`complete` でも、必要な記憶がすべてAIに渡されたとは限らない。**

確認すべき点は次の3つだ。

- 新旧両方の設計判断がモデル入力に含まれていたか。
- 両者の `contradicts` がAIに渡されていたか。
- 矛盾を示す情報があったにもかかわらず、AIが古い判断を採用したのか。

これらを調べることで、記憶の検索、関係の登録・伝達、AIの判断のどこに問題があったのかを切り分けやすくなる。

なお、AgenticReplayが `metadata` モードの場合や、記録上限によって本文が省略された場合は、モデル入力の内容を確認できない。

## 結論

Kiokukoには、検索した記憶に加えて、記憶同士が支持し合っているのか、矛盾しているのかをAIに伝える仕組みがある。

特に興味深いのは、**情報量に制限があるとき、矛盾を示す関係を優先して残す設計**だ。

長期にわたって開発を続け、設計判断が何度も更新されるプロジェクトでは、過去の判断に反する情報も重要になる。

もちろん、保存された関係そのものが正しいとは限らない。最終的な判断では、現在のソースコードや実行結果を過去の記憶より優先する必要がある。

## 確認資料

- [関係情報の実装](https://github.com/askdkc/kiokuko-dsh/blob/5cd81567d7ee0a26e12ac911f4d7c559d88c3555/src/memory/relation-delivery.ts)
- [AI向けの記憶出力処理](https://github.com/askdkc/kiokuko-dsh/blob/5cd81567d7ee0a26e12ac911f4d7c559d88c3555/src/context/model-memory.ts)
- [記憶の配信に関する設計文書](https://github.com/askdkc/kiokuko-dsh/blob/5cd81567d7ee0a26e12ac911f4d7c559d88c3555/docs/memory-delivery.md)
- [既存ユニットテスト](https://github.com/askdkc/kiokuko-dsh/blob/5cd81567d7ee0a26e12ac911f4d7c559d88c3555/tests/dsh/unit/relation-delivery.test.ts)
- [AgenticReplayの仕様](https://github.com/askdkc/kiokuko-dsh/blob/5cd81567d7ee0a26e12ac911f4d7c559d88c3555/docs/agenticreplay-recording.md)

2026年12月25日時点のGitHub mainと前日のコミットとの差分を確認した。変更はバージョン更新に関する2ファイルのみで、今回紹介した機能は既存の実装である。

記事の執筆にあたり、コードの変更やテストの再実行は行っていない。実モデルにおける判断精度の改善量も未測定である。
