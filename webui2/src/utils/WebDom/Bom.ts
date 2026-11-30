export class WebBom {

    private static instance: WebBom | null = null
    private constructor() {}

    public static getInstance(): WebBom {
        if (!WebBom.instance) WebBom.instance = new WebBom()
        return WebBom.instance
    }

    /**
     * 获取当前标签页的历史记录条数
     */
    getBrowserHistory(): number {
        return window.history.length
    }
}
