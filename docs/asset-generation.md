# v1.0.9 左向小跑素材与检查记录

日期：2026-12-13。

## 本轮修正的原因

用户指出 1.0.8 左向素材变成了走路，动作姿态与已确认的右向小跑不同。本轮以右向现有八帧为直接动作参考，逐列对应姿态和时间顺序；制作目标是保留同一套小跑的屈膝、抬蹄、摆臂、躯干倾斜与腾空起伏。

左向成品作为独立 PNG 写入图集第 2 行。运行时直接读取这一行，围巾上的 USTC 已在素材内按正常方向绘制。

## 成品与参考

- `../source-assets/left-run-v1.0.9.png`：1536 × 208，8 格，每格 192 × 208，可直接使用。
- `../source-assets/left-run-generated-source-v1.0.9.png`：最终生成源图，2172 × 724。
- `../source-assets/references/right-run-reference.png`：用户已确认的右向原行，作为逐帧动作基准。
- `../source-assets/references/pose-before-lettering.png`：姿势已对应、文字尚未修正的中间参考。此图仅作维护参考，不作为运行素材。
- `asset-verification.json`：最终图集哈希、采样参数、逐帧轮廓指标及不受影响素材的核对记录。

## 生成与筛选过程

使用内置图像生成工具，没有使用 CLI/API 生图。

1. 第一轮仍改写了部分小跑姿态，经逐帧比较后淘汰。
2. 第二轮把任务限制为各单格的朝向转换。保持第 1–8 列的时间顺序，按原右行对应保留腿形、手臂与纵向起伏。此阶段文字仍反向，不能作为成品。
3. 第三轮只修正各帧围巾上的 USTC。姿势保留，但生成结果带入半透明灰底，因此未直接使用。
4. 第四轮只清理灰底、阴影和杂边，保留正向文字与已核对的小跑姿势，作为最终生成源图。

每次生成后均先检查外形、肢体、动作衔接及文字/透明背景，再决定是否继续下一步。

## 归一化与锚点

最终源图各格共用同一个缩放和纵向采样基准，采用 BICUBIC 采样到 192 × 208。原始列间距为 271.5 px，裁格起点为 `[0,272,543,814,1086,1358,1629,1900]`，每格源裁宽 272 px。

公共仿射矩阵（目标格坐标到源格坐标）：

```text
sourceX = 1.4114898729541205 × targetX + 1.2611633663450732
sourceY = 1.4114898729541205 × targetY + 216.76122064724095
```

再按对应原帧的主眼位置做少量水平整数位移：`[-2,-1,-3,-4,2,0,4,3]` px。此步骤用于消除生图排版造成的左右漂移，不拉伸、不重画人物；各帧纵向位移均为 0，保留小跑的起伏和腾空。

## 逐帧检查

- 对照右向对应帧检查腿部轮廓、屈膝、抬脚高度、手臂和躯干。第 3/4、7/8 帧保留明显的收膝和腾空。
- 最终脚底主体边界依次为 `[199,195,189,181,201,197,189,184]` px；右向对应值为 `[201,196,188,180,200,195,188,184]` px，各帧差值不超过 2 px。
- USTC 正向绘制；手臂自然遮住部分文字的帧保留原有遮挡关系。
- 未发现缺肢、多肢、脚部脱离或明显不合理的肢体重组。
- 透明边缘没有大面积灰底。alpha ≥ 32 的主体均完整位于各自格内；第 8 格顶部只有最高 1/255 的极淡边缘像素，主体从 y=2 开始。
- 图集其余 10 行逐像素保留。其他 7 张运行 PNG 文件逐字节保留。客户端逻辑只更新素材缓存版本，继续使用独立左行和 95 ms / 帧。

![对应姿态对照](right-left-pose-comparison.png)

![最终左向小跑逐帧图](left-run-contact-sheet.png)

## 几何复核方法与范围

只读比较时，将右行 alpha 数组在单格内部作左右坐标对应，再与生成左行比较，时间顺序不变。以 alpha ≥ 32 作轮廓阈值，另比较 y ≥ 150 的腿部区域。最终逐帧指标见 `asset-verification.json`。这些数值仅辅助判断轮廓对应，不能代替肢体、文字和动作的目视检查。

`comparison.html` 同步显示左右对应帧，支持暂停、下一帧和 0.5× 慢放，便于直接观察同一套小跑。它采用实际客户端的左右行定义、95 ms 时长与公共可见时钟。

验证包括静态逐帧目视检查、源图/图集比较、Node 回归与模拟 DOM 冒烟检查。没有进行浏览器实播或 DSH 宿主实机联调。

## 最终采用的提示词

以下依次对应朝向转换、文字修正、背景清理。成品由第三步的整行输出归一化得到。

### 朝向转换

```text
Precise sprite-direction conversion of the supplied image. This is NOT an animation design task.

The input is one strip of EIGHT right-facing running poses, each in a192×208 cell. Convert each INDIVIDUAL CELL to face LEFT with the exact horizontally reflected pose geometry. Keep the eight cells in their CURRENT temporal order.

Required operation conceptually:
output1 = horizontal direction reversal of input1
output2 = horizontal direction reversal of input2
output3 = horizontal direction reversal of input3
output4 = horizontal direction reversal of input4
output5 = horizontal direction reversal of input5
output6 = horizontal direction reversal of input6
output7 = horizontal direction reversal of input7
output8 = horizontal direction reversal of input8
Do not reflect the entire strip as one object, which would reverse the frame order.

Preserve each pose's exact silhouette, vertical placement, knee bends, foot positions, arm positions, head tilt, torso position and relative size. In particular the source's raised/airborne poses at columns3,4,7,8 stay raised by exactly the same amount. The lower poses1,2,5,6 remain lower. Do not align the feet to a new common baseline. Do not convert the run into walking. Do not retime or redesign any pose.

Keep exactly the original character design and all original anatomy, line work, facial expression, cream horns, blue scarf/flower and tail. This stage is ONLY the direction conversion; do not invent other changes. Small scarf lettering will be repaired in a subsequent targeted pass, so pose fidelity has absolute priority here.

Output exactly one row of8 left-facing full-body sprites on actual transparent alpha, equal-width cells with no cropping. Preserve source aspect ratio if supported; otherwise place this one thin row within a larger transparent canvas without distorting it. No extra row, text label, grid line, background, shadow, gray halo or decoration.
```

### USTC 文字修正

```text
Use case: text-localization / precise-object-edit.
The eight LEFT-FACING RUN poses in this transparent sprite strip are now correct and approved. Change ONLY the small white lettering on their blue scarves.

Replace the backwards/malformed scarf lettering in ALL EIGHT frames with exactly:
USTC
Letters U S T C, normal left-to-right uppercase, white, small clean sans-serif, fitted naturally on the existing blue scarf front. Keep the size and placement comparable to the present lettering. Where the hand naturally overlaps the scarf in a pose, preserve that hand and its overlap; do not redraw or move the arm to expose more letters.

Everything outside the scarf lettering must stay unchanged: all eight run poses, bent knees, foot silhouettes, arms, airborne heights, head positions, face expressions, horn/ear shapes, body proportions, scarf shape, flower, tail, outlines, shading and eight-column temporal order. Do not create a new gait, shift any character, align feet to a common floor, resize a character, alter the row, or add a second row. Keep the original pixel layout and canvas extent.

This is ONLY a localized text correction, not a character or animation redraw. Output the whole same eight-frame row on genuine transparent alpha. No background, halo, ground shadow, captions or extra text.
```

### 透明背景清理

```text
Use case: background-extraction.
Remove ONLY the accidental gray/white background and soft shadows/halos from image1. It contains the correct eight left-facing running sprites with correctly readable USTC lettering. Keep those exact sprites and their positions unchanged.

Image2 is the earlier clean-transparent version of the same poses. Use it only as a transparency/edge reference; its backwards scarf lettering is obsolete. The correct lettering to retain is in image1.

Required result:
- Exactly the same eight sprites, same eight-column temporal order, same canvas and cell placements as image1.
- Preserve all character pixels: head, face, horns, ears, scarf with "USTC" in NORMAL readable order, flower, tail, arms, two legs and hoof tips, including their shading and navy outlines.
- Preserve the varying running/airborne heights. Do not move any pose, realign feet, alter anatomy, repaint legs, or resize.
- Every pixel outside the actual character silhouettes must be fully transparent, including between figures, above/below them, and holes between arms/legs/tail.
- Remove the entire cloudy gray/white background and every drop shadow. NO residual gray matte, NO fog, NO fake transparency checkerboard, NO ground line.
- Keep clean antialiased alpha edges around the actual outlines; do not erase pale white fur, ear pink, horn cream, or the white USTC text.
Do not change any lettering or any pose. This is only clean background removal. Output a genuine RGBA transparent PNG strip with one horizontal row of8 sprites.
```

