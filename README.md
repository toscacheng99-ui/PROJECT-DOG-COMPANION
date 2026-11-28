# PROJECT-DOG-COMPANION（黑拉不拉多無聲陪伴網頁）

極簡純前端 3D 狗狗陪伴系統，支援 GitHub Pages 靜態部署。

## 核心功能
- **不規則「哈哈哈」吐氣與隨機轉頭微動**：透過自訂 Three.js Vertex Shader，無需骨骼即可讓坐姿黑拉不拉多產生雙頻率胸腔喘氣起伏、隨機左右轉頭與好奇歪頭。
- **純文字對話框（無聲傾聽）**：打字送出後狗狗會轉正歪頭專心聽，不會調用 API 回嘴，而是跳出內心 OS。
- **個性與 OS 設定抽屜**：可隨時編輯狗狗名字、基本個性（貪吃、想下一餐、想出去玩、黏人）、最愛零食與 OS 台詞庫，並儲存於瀏覽器 `localStorage`。
- **純圖片背景**：支援隨時上傳本機圖片更換背景。

## 快速放入模型並推送到 GitHub
1. 將你的黑拉不拉多 `.glb` 檔案改名為 `dog.glb`，放入 `public/models/dog.glb`。
2. （選填）放一張預設背景圖到 `public/images/bg.jpg`。
3. 執行以下指令推送到 GitHub 並設為 Public：
```bash
npm install
git init
git branch -M main
gh repo create PROJECT-DOG-COMPANION --public --source=. --remote=origin
git add .
git commit -m "Initial dog companion"
git push -u origin main
```
4. 到 GitHub 倉庫的 **Settings -> Pages**，將 **Source** 設為 `GitHub Actions` 即可完成部署。
