export interface Tournament{
    id: string,
    game: {
        id: string,
        name: string
    },

    price: number,
    startTime: Date,
    endTime: Date
}