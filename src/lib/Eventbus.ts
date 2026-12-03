export default class Eventbus{
    event: {[index:string]: Array<(...t:any)=>any>}
	constructor(){
		this.event = {};
		// console.log(this)
	}
	/**
	 * 
	 * @param {string} eventName 
	 * @param {Function} callback 
	 */
	subscribe(eventName: string, callback: (...t:any)=>any){
		if (!this.event[eventName]) {
			this.event[eventName] = [];
		}
		this.event[eventName].push(callback);
	}
	
	/**
	 * 
	 * @param {string} eventName 
	 * @param {Function} callback 
	 * @returns 
	 */
	unSubscribe(eventName: string, callback: (...t:any)=>any){
		if (!this.event[eventName]) return;
		this.event[eventName] = this.event[eventName].filter(cb => cb !== callback);
	}

	/**
	 * 
	 * @param {string} eventName 
	 * @param {any} payload 
	 * @returns {void}
	 */
	dispatch(eventName: string, ...payload:any){
		console.log(`[eventbus:dispatch] ${eventName}`, JSON.stringify(payload[0] ?? ''));
		if (!this.event[eventName]) return;
		this.event[eventName].forEach(cb => {
			cb(...payload);
        });
	}
}