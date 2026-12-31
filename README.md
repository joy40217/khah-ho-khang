# 卡好康

好康卡相報：整理台灣信用卡和簽帳金融卡優惠的網頁，幫你看出哪些優惠還沒登錄、哪些快截止，以及在哪裡消費該刷哪張卡。

「卡好康」是台語 khah hó-khang，「卡」同時指信用卡和「較」，意思是信用卡的好康，也是更划算。

**網站：<https://joy40217.github.io/khah-ho-khang/>**

> [!NOTE]
> 專案還在開發中。

## 功能

- **快速選卡**：第一次打開時，從依銀行排列的清單勾選你有的卡，之後可以在「依卡片」修改
- **待處理**：列出需要登錄和快截止的優惠，不符資格或沒興趣的可以收起來
- **依通路**：選擇網購、超商、海外等通路，比較各張卡的回饋
- **依卡片**：查看每張卡的優惠、年費和基本回饋。卡片有分卡別（例如御璽卡、晶緻卡）時，可以選自己有哪幾種，只看適用的優惠
- **搜尋**：用銀行、卡片、商店或地區找優惠，常見的簡稱和英文名也找得到，例如「中信」「Starbucks」。結果先列你有的卡
- **更新標示**：打開網站時，標示你的卡有哪些新優惠或內容更新，並列出這次改了什麼，也會提示新收錄的卡片
- **加入行事曆**：把登錄開放和截止時間存到手機行事曆，由行事曆提醒
- **加到主畫面**：像 App 一樣開啟，沒有網路時顯示上次讀取的資料

你勾選的「我的卡」「我的卡別」「我已登錄」「我不符資格」「我沒興趣」和看過哪些更新，只存在自己的瀏覽器，不會上傳。網站不會主動推播通知。

## 提案或回報錯誤

需要 GitHub 帳號。先[搜尋現有的 issue](https://github.com/joy40217/khah-ho-khang/issues)，確認沒有人提過，再選擇表單：

| 表單 | 什麼時候用 |
|---|---|
| [新增卡片](https://github.com/joy40217/khah-ho-khang/issues/new?template=new-card.yml) | 網站還沒收錄這張卡 |
| [更新優惠](https://github.com/joy40217/khah-ho-khang/issues/new?template=update-promo.yml) | 已收錄的卡有新優惠、新檔期，或內容改變 |
| [回報錯誤](https://github.com/joy40217/khah-ho-khang/issues/new?template=report-error.yml) | 網站資料和官網不同，或網頁有問題 |

請注意：

- **官網網址必填**，用來查證。無法查證的提案不會採用。
- 一份表單只寫一張卡或一項優惠，不確定的欄位可以留空。
- 用自己的話描述，不要貼上官網的整段文字或圖片。
- issue 是公開的，**不要填寫卡號、帳號、身分證字號等個人資料**。

送出後，我們會對照官網查證，確認後才更新到網站。

沒有 GitHub 帳號或想匿名的話，可以改填 [Google 表單](https://forms.gle/sbBv5o6MUNaQfw8d6)。不用登入，但處理速度會比 GitHub 慢，資料不足的提案可能不會處理。

## 資料怎麼維護

所有資料都由人工對照銀行官網整理，不使用爬蟲。每張卡會依更新頻率定期查核，修改經審核後才上線。

有些銀行的網站條款限制建立連結，這些銀行的優惠不會附連結，請自行到官網查詢。

## 在本機執行

需要 Python 3；執行測試另外需要 Node.js。在專案根目錄執行：

```sh
python -m http.server 8123
```

再用瀏覽器開啟 <http://localhost:8123/site/>。直接點開 `index.html` 會讀不到資料。

執行測試（Windows）：

```sh
node --test tests/*.test.mjs

py -3 -m venv .venv
.venv/Scripts/python -m pip install -r requirements.txt
.venv/Scripts/python -m unittest discover tests
```

macOS 或 Linux 請改用 `python3 -m venv .venv` 和 `.venv/bin/python`。

資料欄位與開發規則請見 [CLAUDE.md](CLAUDE.md)。

## 免責聲明

本站為個人整理，與各銀行無關。優惠內容可能變動或有誤，請以各銀行官網公告為準。
